import 'dart:math' as math;

import '../models/repo_item.dart';

class BehaviorSignal {
  final String repoId;
  final String eventType;
  final String topic;
  final double value;
  final DateTime createdAt;

  const BehaviorSignal({
    required this.repoId,
    required this.eventType,
    required this.topic,
    required this.value,
    required this.createdAt,
  });
}

class InterestEvidence {
  final String topic;
  final double weight;
  final int evidenceCount;
  final List<String> sourceRepos;
  final String summaryReason;
  final bool isBlocked;

  const InterestEvidence({
    required this.topic,
    required this.weight,
    required this.evidenceCount,
    required this.sourceRepos,
    required this.summaryReason,
    this.isBlocked = false,
  });
}

/// Local explainable interest profile & multi-factor reranking engine.
///
/// Follows DESIGN_BLUEPRINT Section 5.3:
/// - 7-day half-life decay: decay = 2^(-dt / 7d)
/// - Anti-noise threshold: implicit deep reads (>=10s / source_click) require >= 2 distinct repos
///   sharing the same primary topic within 30 days.
/// - Explicit strong signals: star (+6), bookmark (+5), topic_fav (+9), recent tag_click (+3 decayed).
/// - Multi-factor score: w1 * tanh(affinity) + w2 * log10(1+stars)/6 + w3 * freshBonus
///   + followBoost - seenPenalty + RoundHash(x, round)
class InterestEngine {
  const InterestEngine._();

  static const double halfLifeDays = 7.0;

  static double decayFactor(DateTime eventTime, DateTime now) {
    final days = math.max(0.0, now.difference(eventTime).inMinutes / (60.0 * 24.0));
    return math.pow(2.0, -days / halfLifeDays).toDouble();
  }

  /// Normalizes a blocked topic/language/category entry by stripping Web backup
  /// prefixes (`topic:`, `lang:`, `cat:`) and lowercasing.
  static String normalizeBlockedEntry(String raw) {
    return raw
        .trim()
        .replaceFirst(RegExp(r'^(?:topic|lang|cat):\s*', caseSensitive: false), '')
        .trim()
        .toLowerCase();
  }

  /// Computes transparent per-topic interest profile with evidence trails.
  static List<InterestEvidence> buildInterestProfile({
    required List<BehaviorSignal> events,
    required Set<String> blockedTopics,
    DateTime? now,
  }) {
    final refNow = now ?? DateTime.now();
    final cutoff30d = refNow.subtract(const Duration(days: 30));
    final cutoff7d = refNow.subtract(const Duration(days: 7));
    final normalizedBlocked = blockedTopics
        .map(normalizeBlockedEntry)
        .where((e) => e.isNotEmpty)
        .toSet();

    final explicitScores = <String, double>{};
    final implicitScores = <String, double>{};
    final implicitDistinctRepos = <String, Set<String>>{};
    final explicitReposByTopic = <String, Set<String>>{};
    final implicitReposByTopic = <String, Set<String>>{};
    final explicitCountsByTopic = <String, int>{};
    final implicitCountsByTopic = <String, int>{};
    final explicitReasonsByTopic = <String, Set<String>>{};
    final implicitReasonsByTopic = <String, Set<String>>{};

    for (final ev in events) {
      if (ev.createdAt.isBefore(cutoff30d)) continue;
      if (!ev.value.isFinite) continue;
      final topic = ev.topic.trim().toLowerCase();
      if (topic.isEmpty) continue;

      final decay = decayFactor(ev.createdAt, refNow);

      switch (ev.eventType) {
        case 'star':
          explicitScores[topic] = (explicitScores[topic] ?? 0) + 6.0 * decay;
          explicitReposByTopic.putIfAbsent(topic, () => {}).add(ev.repoId);
          explicitCountsByTopic[topic] = (explicitCountsByTopic[topic] ?? 0) + 1;
          explicitReasonsByTopic.putIfAbsent(topic, () => {}).add('Star 仓库');
          break;
        case 'unstar':
          explicitScores[topic] = (explicitScores[topic] ?? 0) - 6.0 * decay;
          explicitReposByTopic[topic]?.remove(ev.repoId);
          break;
        case 'bookmark':
          explicitScores[topic] = (explicitScores[topic] ?? 0) + 5.0 * decay;
          explicitReposByTopic.putIfAbsent(topic, () => {}).add(ev.repoId);
          explicitCountsByTopic[topic] = (explicitCountsByTopic[topic] ?? 0) + 1;
          explicitReasonsByTopic.putIfAbsent(topic, () => {}).add('稍后读/收藏');
          break;
        case 'topic_fav':
          explicitScores[topic] = (explicitScores[topic] ?? 0) + 9.0 * decay;
          explicitCountsByTopic[topic] = (explicitCountsByTopic[topic] ?? 0) + 1;
          explicitReasonsByTopic.putIfAbsent(topic, () => {}).add('收藏标签');
          break;
        case 'tag_click':
          if (!ev.createdAt.isBefore(cutoff7d)) {
            explicitScores[topic] = (explicitScores[topic] ?? 0) + 3.0 * decay;
            explicitCountsByTopic[topic] = (explicitCountsByTopic[topic] ?? 0) + 1;
            explicitReasonsByTopic.putIfAbsent(topic, () => {}).add('近 7 天主动检索');
          }
          break;
        case 'read_seconds':
          if (ev.value >= 10.0) {
            implicitScores[topic] = (implicitScores[topic] ?? 0) + 2.5 * decay;
            implicitDistinctRepos.putIfAbsent(topic, () => {}).add(ev.repoId.toLowerCase());
            implicitReposByTopic.putIfAbsent(topic, () => {}).add(ev.repoId);
            implicitCountsByTopic[topic] = (implicitCountsByTopic[topic] ?? 0) + 1;
            implicitReasonsByTopic.putIfAbsent(topic, () => {}).add('深度阅读 ≥10s');
          }
          break;
        case 'source_click':
          implicitScores[topic] = (implicitScores[topic] ?? 0) + 2.0 * decay;
          implicitDistinctRepos.putIfAbsent(topic, () => {}).add(ev.repoId.toLowerCase());
          implicitReposByTopic.putIfAbsent(topic, () => {}).add(ev.repoId);
          implicitCountsByTopic[topic] = (implicitCountsByTopic[topic] ?? 0) + 1;
          implicitReasonsByTopic.putIfAbsent(topic, () => {}).add('跳转原仓');
          break;
        case 'hide':
          explicitScores[topic] = (explicitScores[topic] ?? 0) - 5.0 * decay;
          break;
      }
    }

    final allTopics = <String>{
      ...explicitScores.keys,
      ...implicitScores.keys,
      ...normalizedBlocked,
    };

    final profile = <InterestEvidence>[];
    for (final topic in allTopics) {
      final exp = explicitScores[topic] ?? 0.0;
      final impRepos = implicitDistinctRepos[topic]?.length ?? 0;
      // Anti-noise threshold: implicit deep signals & evidence count only when >= 2 distinct repos share the topic
      final implicitQualified = impRepos >= 2;
      final imp = implicitQualified ? (implicitScores[topic] ?? 0.0) : 0.0;
      final total = exp + imp;
      final isBlocked = normalizedBlocked.contains(topic);

      if (!total.isFinite || (total <= 0.25 && !isBlocked)) continue;

      final mergedRepos = <String>{
        ...?explicitReposByTopic[topic],
        if (implicitQualified) ...?implicitReposByTopic[topic],
      };
      final mergedReasons = <String>{
        ...?explicitReasonsByTopic[topic],
        if (implicitQualified) ...?implicitReasonsByTopic[topic],
      };
      final mergedCount =
          (explicitCountsByTopic[topic] ?? 0) + (implicitQualified ? (implicitCountsByTopic[topic] ?? 0) : 0);

      final safeWeight = total < 0 ? 0.0 : double.parse(total.toStringAsFixed(2));
      profile.add(
        InterestEvidence(
          topic: topic,
          weight: safeWeight,
          evidenceCount: mergedCount,
          sourceRepos: mergedRepos.take(5).toList(),
          summaryReason: (mergedReasons.isEmpty ? const {'历史偏好'} : mergedReasons).join(' · '),
          isBlocked: isBlocked,
        ),
      );
    }

    profile.sort((a, b) {
      if (a.isBlocked != b.isBlocked) return a.isBlocked ? 1 : -1;
      return b.weight.compareTo(a.weight);
    });
    return profile;
  }

  /// Reranks candidate repositories using the multi-factor formula.
  static List<RepoItem> rerank({
    required List<RepoItem> candidates,
    required List<InterestEvidence> profile,
    Set<String> followedOwners = const {},
    Set<String> seenRepoIds = const {},
    Set<String> hiddenRepoIds = const {},
    int round = 0,
    double w1Affinity = 0.42,
    double w2Stars = 0.28,
    double w3Fresh = 0.18,
  }) {
    final activeWeights = <String, double>{
      for (final p in profile)
        if (!p.isBlocked && p.weight.isFinite && p.weight > 0) p.topic.trim().toLowerCase(): p.weight,
    };
    final blockedEntries = <String>{
      for (final p in profile)
        if (p.isBlocked) normalizeBlockedEntry(p.topic),
    }..removeWhere((e) => e.isEmpty);
    final followedLower = followedOwners.map((e) => e.toLowerCase()).toSet();
    final seenLower = seenRepoIds.map((e) => e.toLowerCase()).toSet();
    final hiddenLower = hiddenRepoIds.map((e) => e.toLowerCase()).toSet();

    final safeW1 = w1Affinity.isFinite ? w1Affinity : 0.42;
    final safeW2 = w2Stars.isFinite ? w2Stars : 0.28;
    final safeW3 = w3Fresh.isFinite ? w3Fresh : 0.18;

    final scored = <(RepoItem, double)>[];
    for (final repo in candidates) {
      final repoIdLower = repo.id.toLowerCase();
      if (hiddenLower.contains(repoIdLower)) continue;

      // Single primary topic + bounded secondary topic contribution smoothed via tanh (deduplicated)
      final countedTopics = <String>{};
      final primary = repo.primaryTopic.trim().toLowerCase();
      var rawAffinity = 0.0;
      if (primary.isNotEmpty && countedTopics.add(primary)) {
        rawAffinity += activeWeights[primary] ?? 0.0;
      }
      final cat = repo.category.trim().toLowerCase();
      if (cat.isNotEmpty && countedTopics.add(cat)) {
        rawAffinity += (activeWeights[cat] ?? 0.0) * 0.45;
      }
      for (final t in repo.topics.skip(1).take(2)) {
        final tl = t.trim().toLowerCase();
        if (tl.isNotEmpty && countedTopics.add(tl)) {
          rawAffinity += (activeWeights[tl] ?? 0.0) * 0.25;
        }
      }
      var blockedHits = 0;
      if (blockedEntries.isNotEmpty) {
        final repoTopicsLower = repo.topics.map((t) => t.trim().toLowerCase()).where((t) => t.isNotEmpty).toSet();
        final repoLanguageLower = (repo.language ?? '').trim().toLowerCase();
        final repoCategoryLower = repo.category.trim().toLowerCase();
        for (final blocked in blockedEntries) {
          final matches = repoTopicsLower.contains(blocked) ||
              (repoLanguageLower.isNotEmpty && repoLanguageLower == blocked) ||
              (repoCategoryLower.isNotEmpty && repoCategoryLower == blocked);
          if (matches) {
            blockedHits++;
          }
        }
      }
      final affinity = _tanh(rawAffinity / 8.0) - 2.0 * blockedHits;

      final starFactor = (math.log(1 + math.max(0, repo.stars)) / math.ln10) / 6.0;
      final freshBonus = repo.starsDelta24h > 0
          ? math.min(1.0, (math.log(1 + repo.starsDelta24h) / math.ln10) / 3.0)
          : (repo.trendingSource == 'new_7d' ? 0.65 : 0.25);
      final followBoost = followedLower.contains(repo.owner.toLowerCase()) ? 0.22 : 0.0;
      final seenPenalty = seenLower.contains(repoIdLower) ? 0.35 : 0.0;
      final roundNoise = _roundHash(repo.id, round) * 0.14;

      final score = safeW1 * affinity +
          safeW2 * starFactor +
          safeW3 * freshBonus +
          followBoost -
          seenPenalty +
          roundNoise;

      scored.add((repo, score.isFinite ? score : 0.0));
    }

    scored.sort((a, b) => b.$2.compareTo(a.$2));
    return scored.map((e) => e.$1).toList();
  }

  static double _tanh(double x) {
    final e2x = math.exp(2 * x.clamp(-10.0, 10.0));
    return (e2x - 1) / (e2x + 1);
  }

  static double _roundHash(String repoId, int round) {
    var h = 2166136261 ^ round * 16777619;
    for (var i = 0; i < repoId.length; i++) {
      h ^= repoId.codeUnitAt(i);
      h = (h * 16777619) & 0x7fffffff;
    }
    return (h % 1000) / 1000.0;
  }
}

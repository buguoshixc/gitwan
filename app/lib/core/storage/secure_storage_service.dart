import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Abstraction over secure key-value storage so tokens and API keys always use
/// Android Keystore / iOS Keychain in production while remaining unit-testable.
abstract class SecureStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<void> deleteAll();
}

class FlutterSecureStoreImpl implements SecureStore {
  FlutterSecureStoreImpl()
      : _storage = const FlutterSecureStorage(
          aOptions: AndroidOptions(
            encryptedSharedPreferences: true,
            resetOnError: true,
          ),
        );

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read(String key) async {
    try {
      return await _storage.read(key: key);
    } on PlatformException {
      try {
        await _storage.delete(key: key);
      } catch (_) {}
      return null;
    }
  }

  @override
  Future<void> write(String key, String value) async {
    try {
      await _storage.write(key: key, value: value);
    } on PlatformException {
      try {
        await _storage.delete(key: key);
      } catch (_) {}
      await _storage.write(key: key, value: value);
    }
  }

  @override
  Future<void> delete(String key) async {
    try {
      await _storage.delete(key: key);
    } on PlatformException {
      // Ignore already-corrupted or missing keystore entries during cleanup
    }
  }

  @override
  Future<void> deleteAll() async {
    try {
      await _storage.deleteAll();
    } on PlatformException {
      // Ignore keystore corruption during full wipe
    }
  }
}

class InMemorySecureStore implements SecureStore {
  final Map<String, String> _map = {};

  @override
  Future<String?> read(String key) async => _map[key];

  @override
  Future<void> write(String key, String value) async => _map[key] = value;

  @override
  Future<void> delete(String key) async => _map.remove(key);

  @override
  Future<void> deleteAll() async => _map.clear();
}

class SecureKeys {
  const SecureKeys._();

  static const githubToken = 'gitwan_github_token';
  static const githubAuthMethod = 'gitwan_github_auth_method'; // device_flow | pat
  static String aiApiKey(String presetId) => 'gitwan_ai_key_$presetId';
}

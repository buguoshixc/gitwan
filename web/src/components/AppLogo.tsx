import { useId } from 'react';

export function AppLogo({ size = 34 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 select-none"
      aria-label="GitWan Logo"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0F172A" />
          <stop offset="52%" stopColor="#1E3A8A" />
          <stop offset="100%" stopColor="#0EA5E9" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16.5" fill={`url(#${gradId})`} />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="15"
        stroke="white"
        strokeOpacity="0.22"
        strokeWidth="2"
      />
      <path d="M22 18V47" stroke="white" strokeWidth="5.2" strokeLinecap="round" />
      <path
        d="M22 36C22 27 43.5 36 43.5 22"
        stroke="white"
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="22" cy="18" r="5.2" fill="#38BDF8" stroke="white" strokeWidth="3.2" />
      <circle cx="22" cy="47" r="5.2" fill="#38BDF8" stroke="white" strokeWidth="3.2" />
      <path
        d="M43.5 11.5Q43.5 20 52 20Q43.5 20 43.5 28.5Q43.5 20 35 20Q43.5 20 43.5 11.5Z"
        fill="#FBBF24"
      />
    </svg>
  );
}

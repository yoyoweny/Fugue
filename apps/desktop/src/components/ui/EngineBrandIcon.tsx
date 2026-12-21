import { FugueMark } from './FugueMark';

export type EngineBrandKind =
  | 'fugue'
  | 'dsh'
  | 'claude-code'
  | 'codex'
  | 'gemini'
  | 'opencode'
  | 'direct';

export interface EngineBrandIconProps {
  /** Engine type (`acp:dsh`, `acp:codex`, `native`, etc.), preset ID (`dsh`, `claude-code`, `openai`, ...), or explicit brand kind. */
  engine?: string | null;
  kind?: EngineBrandKind;
  size?: number;
  className?: string;
}

export function resolveEngineBrandKind(engineOrId?: string | null): EngineBrandKind {
  const raw = (engineOrId ?? '').trim().toLowerCase();
  if (!raw) return 'direct';
  if (raw === 'fugue') return 'fugue';
  if (raw === 'dsh' || raw === 'acp:dsh' || raw.includes(':dsh')) return 'dsh';
  if (
    raw === 'claude-code' ||
    raw === 'acp:claude-code' ||
    raw === 'anthropic' ||
    raw.includes('claude')
  ) {
    return 'claude-code';
  }
  if (
    raw === 'codex' ||
    raw === 'acp:codex' ||
    raw === 'bridge:codex' ||
    raw === 'openai' ||
    raw.includes('codex')
  ) {
    return 'codex';
  }
  if (raw === 'gemini' || raw === 'acp:gemini' || raw.includes('gemini')) {
    return 'gemini';
  }
  if (
    raw === 'opencode' ||
    raw === 'acp:opencode' ||
    raw === 'bridge:opencode' ||
    raw.includes('opencode')
  ) {
    return 'opencode';
  }
  return 'direct';
}

/**
 * Custom Warm Atelier 2026 vector brand marks (`currentColor` tinted, zero generic `>_` fallbacks).
 * Exact SVG geometries match `docs/design/warm-atelier-2026.zh-CN.md` §2 1:1 across Desktop & Mobile.
 */
export function EngineBrandIcon({
  engine,
  kind,
  size = 15,
  className
}: EngineBrandIconProps) {
  const resolved = kind ?? resolveEngineBrandKind(engine);

  if (resolved === 'fugue') {
    return <FugueMark size={size} className={className} />;
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      data-brand-icon={resolved}
      className={className}
      aria-hidden="true"
    >
      {resolved === 'dsh' && (
        <>
          <path
            d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
            fill="none"
          />
          <path
            d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z"
            fill="currentColor"
            opacity="0.22"
          />
          <path d="M12 7.2L16.2 12L12 16.8L7.8 12L12 7.2Z" fill="currentColor" />
        </>
      )}

      {resolved === 'claude-code' && (
        <>
          <line x1="12" y1="3" x2="12" y2="8.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="12" y1="15.8" x2="12" y2="21" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="3" y1="12" x2="8.2" y2="12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="15.8" y1="12" x2="21" y2="12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="5.6" y1="5.6" x2="9.3" y2="9.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="14.7" y1="14.7" x2="18.4" y2="18.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="18.4" y1="5.6" x2="14.7" y2="9.3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="9.3" y1="14.7" x2="5.6" y2="18.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="12" r="2" fill="currentColor" />
        </>
      )}

      {resolved === 'codex' && (
        <>
          <path
            d="M12 3.2C15.2 3.2 17.8 5.2 18.6 8.1C20.4 9.5 21 12.1 19.8 14.3C19.5 17.4 16.9 19.9 13.7 20.1C11.9 21.3 9.3 21.1 7.6 19.5C4.7 18.9 2.9 16.1 3.4 13.1C2.6 10.9 3.6 8.4 5.7 7.3C6.8 4.8 9.3 3.2 12 3.2Z"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinejoin="round"
            fill="none"
          />
          <path
            d="M12 7.5L15.9 9.75V14.25L12 16.5L8.1 14.25V9.75L12 7.5Z"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      )}

      {resolved === 'gemini' && (
        <path
          d="M12 2.5C13.1 8.1 15.9 10.9 21.5 12C15.9 13.1 13.1 15.9 12 21.5C10.9 15.9 8.1 13.1 2.5 12C8.1 10.9 10.9 8.1 12 2.5Z"
          fill="currentColor"
        />
      )}

      {resolved === 'opencode' && (
        <>
          <path
            d="M8.5 6.5L3.8 12L8.5 17.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <path
            d="M15.5 6.5L20.2 12L15.5 17.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <circle cx="12" cy="12" r="2.3" fill="currentColor" />
        </>
      )}

      {resolved === 'direct' && (
        <>
          <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.55" fill="none" />
          <path
            d="M8.5 12C8.5 10.1 10.1 8.5 12 8.5C13.9 8.5 15.5 10.1 15.5 12C15.5 13.9 13.9 15.5 12 15.5"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
            fill="none"
          />
          <circle cx="12" cy="12" r="1.4" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

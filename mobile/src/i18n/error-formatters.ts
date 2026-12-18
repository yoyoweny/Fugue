import type { LocalizedUiErrorCopy, MobileErrorCodeKey, MobileStrings, ResolvedMobileLocale } from './types';

function redactInlineSecrets(raw: string): string {
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, 'AIza[REDACTED]')
    .replace(/\bghp_[A-Za-z0-9]{12,}\b/g, 'ghp_[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|key)=)[^&\s]+/gi, '$1[REDACTED]');
}

/**
 * Redacts credentials and maps raw English transport/crypto/HTTP exceptions into
 * natural localized messages so raw English error strings never leak into Chinese UI.
 */
export function formatLocalizedErrorMessage(
  error: unknown,
  locale: ResolvedMobileLocale
): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message ?? '')
          : String(error ?? '');

  const redacted = redactInlineSecrets(raw).trim();
  const lower = redacted.toLowerCase();
  const errCode =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toUpperCase()
      : '';
  const isZh = locale === 'zh-CN';

  if (
    errCode === 'WEBCRYPTO_UNAVAILABLE' ||
    lower.includes('webcrypto') ||
    lower.includes('csprng') ||
    lower.includes('getrandomvalues') ||
    lower.includes('random byte generator')
  ) {
    return isZh
      ? '当前设备缺少安全加密随机数能力，端到端同步暂不可用，请更新客户端后重试'
      : 'Secure cryptographic random generator is unavailable on this device. Please update the app and try again.';
  }

  if (errCode === 'MALFORMED_ENVELOPE' || errCode === 'UNSUPPORTED_ENVELOPE_VERSION') {
    return isZh
      ? '云端加密数据格式不受支持或已损坏，请检查客户端版本'
      : 'Encrypted sync payload format is unsupported or corrupted.';
  }

  if (!redacted) {
    return isZh
      ? '操作未完成，请稍后重试'
      : 'Request could not be completed. Please try again.';
  }

  if (
    /\b(?:401|403)\b/.test(lower) ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('forbidden_token') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('authentication')
  ) {
    return isZh
      ? '验证未通过，请检查 API Key、访问口令或登录状态'
      : 'Authentication failed — check your API key, access token, or sign-in status.';
  }

  if (
    /\b429\b/.test(lower) ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('insufficient_quota') ||
    lower.includes('quota')
  ) {
    return isZh
      ? '请求过于频繁或额度不足，请稍后重试'
      : 'Too many requests or quota reached — please try again shortly.';
  }

  if (
    errCode === 'DECRYPTION_FAILED' ||
    errCode === 'EMPTY_PASSPHRASE' ||
    errCode === 'INVALID_PASSPHRASE_OR_TAMPERED' ||
    lower.includes('unable to decrypt') ||
    lower.includes('decrypt') ||
    lower.includes('passphrase') ||
    lower.includes('e2ee') ||
    lower.includes('aes-gcm') ||
    lower.includes('operationerror') ||
    lower.includes('tag mismatch')
  ) {
    return isZh
      ? '同步密码不正确，请重新输入'
      : 'Incorrect sync password — please try again.';
  }

  if (
    lower.includes('invalid qr') ||
    lower.includes('unrecognized') ||
    lower.includes('pairing uri') ||
    lower.includes('pairing link') ||
    lower.includes('pairing code')
  ) {
    return isZh
      ? '无法识别该二维码，请扫描电脑端 Fugue 顶栏的二维码'
      : 'Unrecognized QR code — scan the pairing code shown in Fugue desktop.';
  }

  if (
    lower.includes('apk') ||
    lower.includes('magic header') ||
    lower.includes('package-archive')
  ) {
    return isZh
      ? '安装包校验未通过，请通过浏览器重新下载'
      : 'Downloaded update failed verification — please download it in your browser.';
  }

  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout')
  ) {
    return isZh
      ? '连接超时，请确认网络畅通且电脑在线'
      : 'Connection timed out — check your network and verify the computer is online.';
  }

  if (
    lower.includes('abort') ||
    lower.includes('cancelled') ||
    lower.includes('canceled')
  ) {
    return isZh ? '已取消' : 'Cancelled.';
  }

  if (
    lower.includes('relay') ||
    lower.includes('target device') ||
    lower.includes('host offline')
  ) {
    return isZh
      ? '电脑当前未连接，请确认电脑端已打开 Fugue'
      : 'Computer is unavailable — make sure Fugue is open on your computer.';
  }

  if (
    /\b(?:500|502|503|504)\b/.test(lower) ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('internal server error')
  ) {
    return isZh
      ? '服务暂时繁忙，请稍后重试'
      : 'Service temporarily busy — please try again shortly.';
  }

  if (
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('ehostunreach') ||
    lower.includes('unreachable') ||
    lower.includes('socket') ||
    lower.includes('websocket')
  ) {
    return isZh
      ? '网络连接失败，请检查当前网络或电脑地址'
      : 'Network connection failed — check your Wi-Fi or computer address.';
  }

  if (isZh) {
    if (/[\u4e00-\u9fff]/.test(redacted)) {
      return redacted;
    }
    return '操作未完成，请检查网络或配置后重试';
  }

  return redacted;
}

/**
 * Resolves structured `MobileUiError` codes into localized recovery card copy.
 */
export function resolveMobileUiErrorCopy(
  code: MobileErrorCodeKey | (string & {}),
  params: Record<string, string> | undefined,
  t: MobileStrings
): LocalizedUiErrorCopy {
  switch (code) {
    case 'ERR_MISSING_API_KEY':
      return {
        title: t.errorMissingApiKeyTitle(params?.vendor ?? params?.provider ?? params?.model),
        detail: t.errorMissingApiKeyDetail,
        primaryAction: t.errorMissingApiKeyPrimary,
        secondaryAction: t.errorMissingApiKeySecondary
      };
    case 'ERR_HOST_OFFLINE':
      return {
        title: t.errorHostOfflineTitle(params?.host ?? params?.deviceName),
        detail: t.errorHostOfflineDetail,
        primaryAction: t.errorHostOfflinePrimary,
        secondaryAction: t.errorHostOfflineSecondary
      };
    case 'ERR_AUTH_FAILED':
      return {
        title: t.errorAuthFailedTitle,
        detail: t.errorAuthFailedDetail,
        primaryAction: t.errorAuthFailedPrimary,
        secondaryAction: t.retry
      };
    case 'ERR_RATE_LIMIT':
      return {
        title: t.errorRateLimitTitle,
        detail: t.errorRateLimitDetail,
        primaryAction: t.errorRateLimitPrimary,
        secondaryAction: t.errorRateLimitSecondary
      };
    case 'ERR_NETWORK':
      return {
        title: t.errorNetworkTitle,
        detail: t.errorNetworkDetail,
        primaryAction: t.errorNetworkPrimary
      };
    case 'ERR_E2EE_PASSPHRASE':
      return {
        title: t.errorE2eePassphraseTitle,
        detail: t.errorE2eePassphraseDetail,
        primaryAction: t.errorE2eePassphrasePrimary
      };
    case 'ERR_LAN_UNREACHABLE':
      return {
        title: t.errorLanUnreachableTitle(params?.host ?? params?.address),
        detail: t.errorLanUnreachableDetail,
        primaryAction: t.errorLanUnreachablePrimary,
        secondaryAction: t.errorLanUnreachableSecondary
      };
    case 'ERR_RPC_FAILED':
    default:
      return {
        title: t.errorRpcFailedTitle,
        detail: params?.detail || t.errorRpcFailedDetail,
        primaryAction: t.errorRpcFailedPrimary
      };
  }
}

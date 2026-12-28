import * as Updates from 'expo-updates';
import { useRef, useState } from 'react';
import { Platform } from 'react-native';

type Action = 'check' | 'download' | 'restart';
type Status = 'idle' | 'checking' | 'downloading' | 'restarting' | 'available' | 'ready' | 'latest'
  | 'checkFailed' | 'downloadFailed' | 'restartFailed' | 'previousFailure' | 'disabled';

type Result = { status: Status; error?: unknown };

// Native errors can contain signed asset URLs and response bodies. Only show known causes.
function failureReason(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error ?? '');
  const http = message.match(/\b(?:http(?: response error)?|status(?: code)?|response code)[:=\s]+([45]\d{2})\b/i);
  if (http) return { key: 'http', code: http[1] } as const;
  if (/timed?\s*out|ETIMEDOUT|-1001\b|超[时時]/i.test(message)) return { key: 'timeout' } as const;
  if (/ENOSPC|no space|disk (?:is )?full|not enough (?:free )?space|空间不足|空間不足/i.test(message)) return { key: 'storage' } as const;
  if (/code sign|incorrect signature|checksum|hash mismatch|sha-256|parse manifest/i.test(message)) return { key: 'invalid' } as const;
  if (/network|internet|offline|connect|unknownhost|resolve host|dns|socket|NSURLErrorDomain|hostname|网络|網路|联网|連線|连接|連接|主机名|主機名稱|互[联聯][网網]/i.test(message)) {
    return { key: 'network' } as const;
  }
  if (/server|service unavailable|服务器|伺服器/i.test(message)) return { key: 'server' } as const;
  return { key: 'unknown' } as const;
}

function currentStatus(native: Updates.UseUpdatesReturnType, manual?: Result): Result {
  if (!Updates.isEnabled || Platform.OS === 'web' || !Updates.channel) return { status: 'disabled' };
  if (manual?.status === 'restartFailed' || manual?.status === 'restarting') return manual;
  if (native.isRestarting) return { status: 'restarting' };
  if (native.isDownloading) return { status: 'downloading' };
  if (native.isChecking || native.isStartupProcedureRunning) return { status: 'checking' };
  if (native.isUpdatePending) return { status: 'ready' };
  // A failed automatic download can stay in the native state after a successful manual check.
  if (manual) return manual;
  if (native.checkError) return { status: 'checkFailed' };
  if (native.downloadError) return { status: 'downloadFailed' };
  if (native.isUpdateAvailable) return { status: 'available' };
  return { status: native.lastCheckForUpdateTimeSinceRestart ? 'latest' : 'idle' };
}

export function useAppUpdates() {
  const native = Updates.useUpdates();
  const [manual, setManual] = useState<Result>();
  const inFlight = useRef(false);
  const { status, error } = currentStatus(native, manual);
  const busy = status === 'checking' || status === 'downloading' || status === 'restarting';
  const action: Action = status === 'ready' || status === 'restartFailed' ? 'restart'
    : status === 'available' || status === 'downloadFailed' ? 'download' : 'check';

  async function run() {
    if (inFlight.current || busy || status === 'disabled') return;
    inFlight.current = true;
    try {
      if (action === 'restart') {
        setManual({ status: 'restarting' });
        await Updates.reloadAsync();
      } else if (action === 'download') {
        setManual({ status: 'downloading' });
        const result = await Updates.fetchUpdateAsync();
        setManual({ status: result.isNew || result.isRollBackToEmbedded ? 'ready' : 'latest' });
      } else {
        setManual({ status: 'checking' });
        const result = await Updates.checkForUpdateAsync();
        if (result.reason === Updates.UpdateCheckResultNotAvailableReason.UPDATE_PREVIOUSLY_FAILED) {
          setManual({ status: 'previousFailure' });
        } else {
          setManual({ status: result.isAvailable || result.isRollBackToEmbedded ? 'available' : 'latest' });
        }
      }
    } catch (caught) {
      setManual({ status: `${action}Failed`, error: caught });
    } finally {
      inFlight.current = false;
    }
  }

  const nativeError = status === 'checkFailed' ? native.checkError : status === 'downloadFailed' ? native.downloadError : undefined;
  const reason = failureReason(error);
  const progress = native.isDownloading ? native.downloadProgress : undefined;
  return {
    status,
    action,
    run,
    busy,
    reason: reason.key === 'unknown' && nativeError ? failureReason(nativeError) : reason,
    percent: progress !== undefined && Number.isFinite(progress) ? Math.floor(Math.max(0, Math.min(1, progress)) * 100) : undefined,
    current: native.currentlyRunning,
    lastChecked: native.lastCheckForUpdateTimeSinceRestart,
  };
}

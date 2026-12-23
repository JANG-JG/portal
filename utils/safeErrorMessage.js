/**
 * API 응답용 안전 오류 메시지 필터 (safeErrorMessage.js)
 * 의도된 한국어 검증 메시지는 유지하고 SQLite·시스템·영문 스택 예외 노출을 차단한다.
 */

const INTERNAL_ERROR_RE = /SQLITE_|ENOENT|EACCES|ECONN|ETIMEDOUT|EPIPE|TypeError|ReferenceError|SyntaxError|RangeError|Cannot read|is not a function|HTTP_\d|OLLAMA_|GEMINI_|at\s+\S+\s+\(/i;
const HANGUL_RE = /[가-힣]/;

function safeErrorMessage(err, fallback = '요청 처리 중 오류가 발생했습니다.') {
    const msg = typeof err?.message === 'string' ? err.message.trim() : '';
    if (!msg) return fallback;
    if (INTERNAL_ERROR_RE.test(msg)) return fallback;
    if (!HANGUL_RE.test(msg)) return fallback;
    return msg;
}

module.exports = { safeErrorMessage };

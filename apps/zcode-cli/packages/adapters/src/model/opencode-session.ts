const OPENCODE_ROOT_DOMAIN = "opencode.ai";
// Go 产品线有 zen/go 与 inference/go 两条历史路径；两者都要求 x-opencode-session，
// 否则网关返回 MissingSessionID。
const OPENCODE_GO_PATHS = ["/zen/go/v1", "/inference/go/v1"];

export function isOpenCodeGoBaseUrl(baseURL: string | undefined): boolean {
  const trimmed = baseURL?.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase();
    const path = url.pathname.replace(/\/+$/u, "").toLowerCase();
    return (
      (hostname === OPENCODE_ROOT_DOMAIN || hostname.endsWith(`.${OPENCODE_ROOT_DOMAIN}`)) &&
      OPENCODE_GO_PATHS.includes(path)
    );
  } catch {
    return false;
  }
}

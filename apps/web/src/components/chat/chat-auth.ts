export const CHAT_LOGIN_URL = "/auth/login?return_to=/chat";

/** 未登录或会话过期时跳转登录页（保留回到 /chat 的 return_to）。 */
export function redirectToLogin(): void {
	if (typeof window !== "undefined") {
		window.location.href = CHAT_LOGIN_URL;
	}
}

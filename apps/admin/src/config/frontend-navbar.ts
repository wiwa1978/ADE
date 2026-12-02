export interface FrontendNavItem { title: string; url: string }
export interface FrontendAuthItem { title: string; url: string }
export const FrontendNavItems: FrontendNavItem[] = [];
export const FrontendAuthItems: Record<string, FrontendAuthItem> = { login: { title: "login", url: "/login" }, signup: { title: "signUp", url: "/signup" } };

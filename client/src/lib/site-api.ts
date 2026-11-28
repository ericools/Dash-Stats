// Empty for the Replit app; the static export supplies the public API origin.
const apiOrigin = (import.meta.env.VITE_PUBLIC_API_ORIGIN || "").replace(/\/$/, "");

export function siteApi(path: string): string {
  return `${apiOrigin}${path}`;
}

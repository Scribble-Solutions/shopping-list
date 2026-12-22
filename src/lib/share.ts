export function appBaseUrl(): string {
  return window.location.origin + window.location.pathname;
}

export function boardLink(boardToken: string): string {
  return appBaseUrl() + "#/b/" + boardToken;
}

export function storeLink(storeToken: string): string {
  return appBaseUrl() + "#/s/" + storeToken;
}

export function templateLink(templateToken: string): string {
  return appBaseUrl() + "#/t/" + templateToken;
}

export async function shareLink(title: string, text: string, url: string): Promise<"shared" | "copied" | "failed"> {
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "shared";
      // fall through to copy
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok ? "copied" : "failed";
    } catch {
      return "failed";
    }
  }
}

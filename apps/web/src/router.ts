import { useEffect, useState } from "react";

// Two routes don't justify a router dependency yet: "/" and "/s/{joinToken}".

export type Route = { page: "home" } | { page: "session"; joinToken: string } | { page: "not-found" };

export function parseRoute(pathname: string): Route {
  if (pathname === "/") return { page: "home" };
  const match = /^\/s\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  if (match?.[1]) return { page: "session", joinToken: match[1] };
  return { page: "not-found" };
}

export function navigate(path: string): void {
  history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [pathname, setPathname] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
    };
  }, []);
  return parseRoute(pathname);
}

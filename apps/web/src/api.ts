export interface Health {
  status: "ok";
  database: {
    serverVersion: string;
    latestMigration: string | null;
  };
}

export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch("/api/health", signal ? { signal } : {});
  if (!res.ok) throw new Error(`Health check failed: HTTP ${String(res.status)}`);
  return (await res.json()) as Health;
}

import type {
  PluginClientContext,
  PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { linksList, type ProjectLink } from "./shared/links";

const REFRESH_MS = 60_000;

function CloudBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const list = useRpc(linksList);
  const { data } = useQuery({
    queryKey: ["cf-links"],
    queryFn: () => list({}),
    refetchInterval: REFRESH_MS,
  });
  const cf = data?.[workspaceId]?.filter((l) => l.kind === "cloudflare");
  if (!cf?.length) return null;
  return <WorkspaceRowBadge icon="Cloud" tone="info" accessibilityLabel={cf[0].label} />;
}

function menuFor(links: ProjectLink[]) {
  return {
    kind: "menu" as const,
    items: links.map((link, i) => ({
      kind: "item" as const,
      id: `link-${i}`,
      title: link.kind === "github" ? `GitHub · ${link.label}` : link.label,
      icon: link.kind === "github" ? "Github" : "Globe",
      behavior: { kind: "action" as const, onPress: () => openExternalUrl(link.url) },
    })),
  };
}

type Registration = { update(patch: object): void; remove(): void };

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({ id: "cf", title: "Cloudflare URL", icon: "Cloud", Component: CloudBadge }),
    );
  }

  // One header menu per workspace that has links, refreshed on a timer.
  const buttons = new Map<string, { key: string; reg: Registration }>();
  let stopped = false;

  async function refresh() {
    let data: Record<string, ProjectLink[]>;
    try {
      data = await client.rpc(linksList, {});
    } catch {
      return;
    }
    if (stopped) return;
    for (const [workspaceId, links] of Object.entries(data)) {
      const key = JSON.stringify(links);
      const existing = buttons.get(workspaceId);
      if (existing?.key === key) continue;
      const button = { title: "Open live site / repo", icon: "ExternalLink", behavior: menuFor(links) };
      if (existing) {
        existing.reg.update(button);
        existing.key = key;
      } else {
        try {
          buttons.set(workspaceId, { key, reg: client.addHeaderButton({ id: "cf-links", workspaceId, button }) });
        } catch {
          // Duplicate or unknown workspace on this host: skip.
        }
      }
    }
    for (const [workspaceId, b] of buttons) {
      if (!data[workspaceId]) {
        b.reg.remove();
        buttons.delete(workspaceId);
      }
    }
  }

  void refresh();
  const timer = setInterval(() => void refresh(), REFRESH_MS);

  return () => {
    stopped = true;
    clearInterval(timer);
    for (const b of buttons.values()) b.reg.remove();
    for (const c of cleanups) c();
  };
}

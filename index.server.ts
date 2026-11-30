import type { PluginServerContext } from "@getpaseo/plugin/server";
import { detectLinks } from "./server/detect";
import { linksList, type ProjectLink } from "./shared/links";

export default function contribute(server: PluginServerContext) {
  server.handle(linksList, async (_input, { paseo }) => {
    const result: Record<string, ProjectLink[]> = {};
    let cursor: string | undefined;
    do {
      const page = await paseo.workspaces.list({ page: { limit: 100, cursor } });
      await Promise.all(
        page.entries.map(async (entry) => {
          const dir = paseo.workspaces.ref(entry).directory;
          if (!dir) return;
          const links = await detectLinks(dir);
          if (links.length) result[entry.id] = links;
        }),
      );
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return result;
  });
  return () => {};
}

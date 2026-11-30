import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const linkSchema = z.object({
  kind: z.enum(["github", "cloudflare"]),
  label: z.string(),
  url: z.string(),
});
export type ProjectLink = z.infer<typeof linkSchema>;

/** workspaceId -> links found in that workspace's checkout. */
export const linksList = defineRpc({
  name: "cf-links.list",
  input: z.object({}),
  output: z.record(z.string(), z.array(linkSchema)),
});

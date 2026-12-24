import type { QueryClient } from "@tanstack/react-query";
import type { Category } from "../../lib/api";

// One local navigation. Keep example IDs out of URLs, browser history and persistent storage.
export const exampleDraftKey = ["organize", "exampleDraft"] as const;
export const quickExamplesLimit = 10;
export function startExampleDraft(client: QueryClient, name: string, ids: string[]) {
  const category: Category = { key: "c1", name, description: "", examples: ids };
  client.setQueryData(exampleDraftKey, category);
}

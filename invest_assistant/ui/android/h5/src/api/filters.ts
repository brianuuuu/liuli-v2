export type NewsTab = "all" | "sentiment" | "important" | "materials" | "announcement";
export type NewsSourceTab = Exclude<NewsTab, "materials">;

export function newsQueryForTab(tab: NewsSourceTab): Record<string, string | boolean> {
  switch (tab) {
    case "sentiment":
      return { source_type: "sentiment" };
    case "important":
      return { important_only: true };
    case "announcement":
      return { source_type: "announcement" };
    default:
      return {};
  }
}

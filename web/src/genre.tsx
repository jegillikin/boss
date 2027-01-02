import { useData } from "./hooks.ts";
import type { Category, Item } from "./api.ts";

/** The 40 genre clusters, loaded once per page. */
export function useCategories(): Category[] {
  return useData<{ categories: Category[] }>("/api/categories").data?.categories ?? [];
}

/** Genre picker, grouped by section. Choosing "Automatic" hands it back to BOSS. */
export function GenreSelect({
  item,
  categories,
  disabled,
  onSave,
}: {
  item: Item;
  categories: Category[];
  disabled?: boolean;
  onSave: (categoryId: number | null) => void;
}) {
  const groups = [...new Set(categories.map((c) => c.grp))];
  return (
    <select
      className="genre"
      value={item.category_id ?? ""}
      disabled={disabled}
      aria-label="Genre"
      title={item.category_basis ?? undefined}
      onChange={(e) => onSave(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">{item.category_source === "manual" ? "Automatic (let BOSS choose)" : "No genre yet"}</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {categories
            .filter((c) => c.grp === g)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Badge shown when BOSS isn't sure of a genre and a person should check it. */
export function GenreFlag({ item }: { item: Item }) {
  if (!item.category_review) return null;
  return (
    <span className="badge warn-badge" title={item.category_basis ?? "Not enough subject information"}>
      Check genre
    </span>
  );
}

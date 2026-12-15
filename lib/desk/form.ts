const MAX_FIELDS = 60;
const MAX_LENGTH = 5000;

/** Plain JSON fields as a form, so the desk uses the same validated actions as the current site. Lists repeat the field. */
export function toForm(body: unknown): FormData {
  const form = new FormData();
  if (!body || typeof body !== "object" || Array.isArray(body)) return form;
  for (const [k, v] of Object.entries(body).slice(0, MAX_FIELDS)) {
    for (const x of Array.isArray(v) ? v.slice(0, MAX_FIELDS) : [v]) {
      if (typeof x === "string" || typeof x === "number") form.append(k, String(x).slice(0, MAX_LENGTH));
    }
  }
  return form;
}

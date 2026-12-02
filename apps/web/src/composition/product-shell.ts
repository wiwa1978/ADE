/**
 * How the installed product presents the signed-in customer shell. A product hook: products
 * replace these values, and the platform pages read them instead of hard-coding a product.
 */

/** Where customers land after signing in or signing up, and where the sidebar logo links. */
export const productHomePath = "/dashboard";

/** Page metadata for the signed-in customer pages. */
export const productShellMetadata = {
  title: "Dashboard - Notes",
  description: "Notes customer dashboard",
};

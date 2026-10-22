/** Image metadata persisted by the Shopify catalog sync; no provider request required. */
export function productImageUrl(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const featuredMedia = (raw as { featuredMedia?: unknown }).featuredMedia;
  if (!featuredMedia || typeof featuredMedia !== 'object') return null;
  const preview = (featuredMedia as { preview?: unknown }).preview;
  if (!preview || typeof preview !== 'object') return null;
  const image = (preview as { image?: unknown }).image;
  if (!image || typeof image !== 'object') return null;
  const url = (image as { url?: unknown }).url;
  return typeof url === 'string' && url.length > 0 ? url : null;
}

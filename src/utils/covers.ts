/** Artwork is available only through the validated library endpoint. */
export function getCoverUrl(coverPath: string | null | undefined): string {
  if (!coverPath) return "";
  return `http://127.0.0.1:4040/api/cover?path=${encodeURIComponent(coverPath)}`;
}

/** Preserve the card layout when a cached cover is missing. Never retry as a file URL. */
export function handleCoverError(
  e: React.SyntheticEvent<HTMLImageElement>,
  _coverPath: string | null | undefined
) {
  const placeholder = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#181827"/><path d="M40 16v28a7 7 0 1 1-4-6V22l-14 4v23a7 7 0 1 1-4-6V22z" fill="#8d83bd"/></svg>')}`;
  if (e.currentTarget.src !== placeholder) e.currentTarget.src = placeholder;
}

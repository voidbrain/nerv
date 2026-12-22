/**
 * B-468: a recipe card's photos are addresses (`/api/photos/<id>`) that need the bearer token, and an `<img>` cannot send
 * it. The page fetches each photo with the token (`load`) and shows the card with the returned blob address instead, so
 * the long-lived token never travels in an address. A photo that fails to load keeps its address.
 */
export async function withLoadablePhotos(surface: unknown, load: (url: string) => Promise<string>): Promise<unknown> {
  const card = surface as { component?: string; props?: { photos?: unknown } } | null;
  if (card?.component !== 'nerv-recipe-card' || !Array.isArray(card.props?.photos)) return surface;
  const photos = await Promise.all(
    (card.props.photos as { url?: unknown }[]).map(async (photo) => {
      if (typeof photo?.url !== 'string') return photo;
      try {
        return { ...photo, url: await load(photo.url) };
      } catch {
        return photo;
      }
    }),
  );
  return { ...card, props: { ...card.props, photos } };
}

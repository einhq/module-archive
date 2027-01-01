import { ALBUMS_ROOT } from '@archive/paths';
import { assertEquals } from '@std/assert';
import { mediaItemFrom } from '@ein/ui/lib';
import { renditionTable } from '@ein/ui/signals';
import { itemAtAngle, itemShownLarger, lightboxPhotoSources } from '../lightbox-image.ts';

const path = `${ALBUMS_ROOT}/trip/photo.jpg`;

// The lightbox's sizes, as a rendition table names them.
renditionTable.value = {
  image: {
    small: { width: 800, height: 800, fit: 'contain', quality: 60, kinds: ['photo'] },
    medium: { width: 1600, height: 1600, fit: 'contain', quality: 60, kinds: ['photo'] },
    large: { width: 2560, height: 2560, fit: 'contain', quality: 60, kinds: ['photo'] },
  },
  video: {},
  audio: {},
};

Deno.test('lightbox photo sources drop the failed rendition ladder for the original', () => {
  assertEquals(
    lightboxPhotoSources({
      path,
      fullUrl: `/file${path}/thumbnails/1600x1600.avif`,
      srcSet: `/file${path}/thumbnails/800x800.avif 800w, /file${path}/thumbnails/1600x1600.avif 1600w`,
    }, 2),
    {
      primary: {
        src: `/file${path}/thumbnails/1600x1600.avif?v=2`,
        srcSet: `/file${path}/thumbnails/800x800.avif?v=2 800w, /file${path}/thumbnails/1600x1600.avif?v=2 1600w`,
      },
      fallback: { src: `/file${path}?v=2` },
    },
  );
});

Deno.test('an animation is shown from its original, which plays; one turned by hand from its renditions', () => {
  const animation = { path, fullUrl: `/file${path}/thumbnails/1600x1600.avif`, srcSet: `/file${path}/thumbnails/800x800.avif 800w`, mimetype: 'image/gif' };
  assertEquals(lightboxPhotoSources(animation, 2), { primary: { src: `/file${path}?v=2` } });
  assertEquals(lightboxPhotoSources({ ...animation, angle: 90 }, 2).primary.src, `/file${path}/thumbnails/1600x1600.avif?v=2`);

  // Most WebP pictures are stills, so one plays only when it is said to move.
  const webp = { ...animation, mimetype: 'image/webp' };
  assertEquals(lightboxPhotoSources({ ...webp, animated: true }, 2), { primary: { src: `/file${path}?v=2` } });
  assertEquals(lightboxPhotoSources(webp, 2).primary.src, `/file${path}/thumbnails/1600x1600.avif?v=2`);
});

Deno.test('lightbox photo sources do not retry an original as its own fallback', () => {
  assertEquals(lightboxPhotoSources({ path, fullUrl: `/file${path}`, srcSet: '' }, 0), {
    primary: { src: `/file${path}` },
  });
});

Deno.test('an item turned a quarter describes its renditions at the swapped shape', () => {
  const landscape = mediaItemFrom({ path, mimetype: 'image/jpeg', width: 4000, height: 3000 });
  assertEquals(landscape.srcSet.split(', ').map((entry) => entry.split(' ')[1]), ['800w', '1600w', '2560w']);

  const turned = itemAtAngle(landscape, 90);
  assertEquals(turned.angle, 90);
  assertEquals(turned.id, landscape.id);
  assertEquals(turned.srcSet.split(', ').map((entry) => entry.split(' ')[1]), ['600w', '1200w', '1920w']);
  assertEquals(itemAtAngle(turned, 0).srcSet, landscape.srcSet);
});

Deno.test('a small photo shown as its enlarged copy is drawn from the copy, at the sizes the copy has', () => {
  const small = mediaItemFrom({ path, mimetype: 'image/jpeg', width: 640, height: 480, angle: 90 });
  const copy = { name: 'restored-1.png', path: `${path}/versions/restored-1.png`, width: 2560, height: 1920, thumbnails: true as const, shown: true as const };
  assertEquals(small.srcSet, `/file${path}/thumbnails/800x800.avif 480w`);

  const larger = itemShownLarger(small, [copy]);
  assertEquals([larger.id, larger.path], [small.id, small.path]);
  assertEquals(larger.fullUrl, `/file${copy.path}/thumbnails/1600x1600.avif`);
  assertEquals(
    larger.srcSet,
    `/file${copy.path}/thumbnails/800x800.avif 600w, /file${copy.path}/thumbnails/1600x1600.avif 1200w, /file${copy.path}/thumbnails/2560x2560.avif 1920w`,
  );

  // Not shown, or no larger: the photo's own renditions, which answer with the copy's.
  assertEquals(itemShownLarger(small, [{ ...copy, shown: undefined }]), small);
  assertEquals(itemShownLarger(small, [{ ...copy, width: 640, height: 480 }]), small);
});

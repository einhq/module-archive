import type { StagingList } from '@archive/staging/api';
import { UploadDropzone } from '@ein/ui/components';
import { SimpleGrid } from '@mantine/core';
import { CategoryCard } from './CategoryCard.tsx';

type Props = {
  list: StagingList;
  /** Open a category's page. */
  onOpen: (category: string) => void;
};

/**
 * `/staging` without a category: a card per category, two side by side at most and one on a phone,
 * each counted by itself. The overview has no Upload of its own: files dragged
 * over it raise a tile per category, and those dropped on one go into its today's folder, folders
 * and all, as its page's Upload would. What waits to be sorted is on the category pages: the
 * folders of the default category that look like one source, and each category's GPS tracks and
 * family trees.
 */
export function CategoryOverview({ list, onOpen }: Props) {
  const targets = list.categories.map((category) => ({ path: category.uploadPath, label: category.label, description: 'Drop here to add to this category' }));
  return (
    <>
      <UploadDropzone targets={targets} keepFolders />
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='md' px='md'>
        {list.categories.map((category) => <CategoryCard key={category.name} user={list.user} category={category} onOpen={() => onOpen(category.name)} />)}
      </SimpleGrid>
    </>
  );
}

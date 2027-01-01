/** The tabs of a category's page in the order they stand; the first is the one it opens on. */
const TABS = ['sort', 'files', 'duplicates', 'look-alikes', 'google-albums', 'done', 'info'] as const;
type StagingTab = typeof TABS[number];

const isTab = (value: string | null): value is StagingTab => TABS.includes(value as StagingTab);

/** The tab a category's URL is on: the one `?tab=` names, Files for one that says only which folder or view, else the first. */
export const tabOf = (params: URLSearchParams): StagingTab => {
  const named = params.get('tab');
  if (isTab(named)) return named;
  return params.has('dir') || params.has('view') ? 'files' : TABS[0];
};

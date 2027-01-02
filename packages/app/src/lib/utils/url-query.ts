import { replaceState } from '$app/navigation';
import { setOrDeleteSearchParam, type UrlSearchParamValue } from './url-search-params';

export type UrlSearchParamPatch = Record<string, UrlSearchParamValue>;
export type UrlSearchParamPatchFn = (params: URLSearchParams) => void;

type OverlayPageState = App.PageState & { settingsOverlay?: boolean };

export function patchCurrentUrlSearchParams(
  patch: UrlSearchParamPatch | UrlSearchParamPatchFn,
): string {
  if (typeof window === 'undefined') return '';

  const params = new URLSearchParams(window.location.search);
  const state = currentPageState();
  // A shallow-routed overlay owns the current URL and history entry; pages kept
  // mounted behind it must not rewrite the overlay URL or reset its router state.
  if (state.settingsOverlay) {
    return params.toString();
  }
  if (typeof patch === 'function') {
    patch(params);
  } else {
    for (const [key, value] of Object.entries(patch)) {
      setOrDeleteSearchParam(params, key, value);
    }
  }

  const nextSearch = params.toString();
  if (nextSearch !== currentSearchString()) {
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    replaceState(nextUrl, state);
  }

  return nextSearch;
}

export { setOrDeleteSearchParam } from './url-search-params';

function currentSearchString(): string {
  return window.location.search.startsWith('?')
    ? window.location.search.slice(1)
    : window.location.search;
}

function currentPageState(): OverlayPageState {
  const historyState = window.history.state as {
    'sveltekit:states'?: OverlayPageState | null;
  } | null;
  return historyState?.['sveltekit:states'] ?? {};
}

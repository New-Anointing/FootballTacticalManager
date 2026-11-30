import { api } from '../account/api';
import type { Board } from '../model/board';
import type { Tactic } from '../model/types';

/** Who can see a share. Checked on the server; the browser only shows it. */
export type Visibility = 'public' | 'followers' | 'unlisted';
export type ShareKind = 'tactic' | 'board';

export const VISIBILITY_LABEL: Record<Visibility, string> = {
  public: 'Public',
  followers: 'Followers only',
  unlisted: 'Unlisted',
};
export const VISIBILITY_HINT: Record<Visibility, string> = {
  public: 'On your profile and in your followers’ feeds. Anyone with the link can open it.',
  followers: 'Only people who follow you, signed in, can open it. Shown in their feeds.',
  unlisted: 'Not listed anywhere. Anyone with the link can open it.',
};

export interface PublicProfile {
  username: string;
  displayName: string | null;
}

export interface ShareSummary {
  id: string;
  kind: ShareKind;
  name: string;
  visibility: Visibility;
  createdAt: number;
  publishedAt: number;
  owner: PublicProfile;
  likes: number;
  saves: number;
  liked: boolean;
  isOwner: boolean;
  format: number | null;
  steps: number | null;
  /** Your own shares only: the id of the tactic or board it was shared from. */
  sourceId?: string;
}

export interface Share extends ShareSummary {
  data: Tactic | Board;
}

export interface SharePage {
  shares: ShareSummary[];
  next: string | null;
}

export interface Profile extends PublicProfile {
  bio: string;
  joinedAt: number;
  followers: number;
  following: number;
  isFollowing: boolean;
  followsYou: boolean;
  isMe: boolean;
}

export const shareLink = (id: string) => `${location.origin}${location.pathname}#/s/${id}`;
export const profileLink = (username: string) => `#/u/${username}`;
export const showName = (p: PublicProfile) => p.displayName || `@${p.username}`;

const enc = encodeURIComponent;
const page = (path: string, before?: string | null) => (before ? `${path}${path.includes('?') ? '&' : '?'}before=${enc(before)}` : path);

export const socialApi = {
  myProfile: () => api<{ profile: { username: string | null; displayName: string | null; bio: string } }>('profile'),
  saveProfile: (p: { username: string; displayName: string; bio: string }) => api<{ user: import('../account/api').AccountUser }>('profile', { body: p }),
  profile: (username: string) => api<{ profile: Profile } & SharePage>(`users/${enc(username)}`),
  profileShares: (username: string, before: string) => api<SharePage>(page(`users/${enc(username)}/shares`, before)),
  followers: (username: string) => api<{ users: PublicProfile[]; next: string | null }>(`users/${enc(username)}/followers`),
  following: (username: string) => api<{ users: PublicProfile[]; next: string | null }>(`users/${enc(username)}/following`),
  follow: (username: string, on: boolean) =>
    api<{ following: boolean; followers: number }>(`users/${enc(username)}/follow`, on ? { body: {} } : { method: 'DELETE' }),
  search: (q: string) => api<{ users: PublicProfile[] }>(`users?q=${enc(q)}`),
  feed: (before?: string | null) => api<SharePage>(page('feed', before)),
  discover: (before?: string | null) => api<SharePage>(page('discover', before)),
  share: (id: string) => api<{ share: Share }>(`shares/${enc(id)}`),
  mine: (kind: ShareKind, source: string) => api<{ shares: ShareSummary[] }>(`shares/mine?kind=${kind}&source=${enc(source)}`),
  create: (kind: ShareKind, data: Tactic | Board, visibility: Visibility) => api<{ share: ShareSummary }>('shares', { body: { kind, data, visibility } }),
  update: (id: string, patch: { data?: Tactic | Board; visibility?: Visibility }) => api<{ share: ShareSummary }>(`shares/${enc(id)}`, { body: patch }),
  stop: (id: string) => api<{ ok: true }>(`shares/${enc(id)}`, { method: 'DELETE' }),
  like: (id: string, on: boolean) => api<{ liked: boolean; likes: number }>(`shares/${enc(id)}/like`, on ? { body: {} } : { method: 'DELETE' }),
  saved: (id: string) => api<{ saves: number }>(`shares/${enc(id)}/saved`, { body: {} }),
};

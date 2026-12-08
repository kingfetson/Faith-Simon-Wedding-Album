export type WeddingChapter =
  | 'ceremony'
  | 'cocktail'
  | 'dinner'
  | 'dancing'
  | 'portraits';

export type PhotoStatus = 'active' | 'removal_requested';
export type RemovalStatus = 'pending' | 'approved' | 'declined';

export const ALBUM_ID = 'elena-marcus-2026';
export const BOOTSTRAPPED_ADMIN_EMAIL = 'jubileefestus@gmail.com';

export const FIELD_LIMITS = {
  CAPTION_MAX: 400,
  COMMENT_MAX: 500,
  REASON_MIN: 3,
  REASON_MAX: 400,
  ADMIN_NOTE_MAX: 300,
  NAME_MAX: 80,
  TITLE_MAX: 120,
  SUBTITLE_MAX: 200,
  TAG_MAX: 50,
  MAX_TAGS: 10,
  WISH_MIN: 3,
  WISH_MAX: 800,
  RELATIONSHIP_MAX: 60,
  ROLE_LABEL_MAX: 40,
} as const;

export const CHAPTER_OPTIONS: { id: WeddingChapter | 'all'; label: string }[] = [
  { id: 'all', label: 'All Moments' },
  { id: 'ceremony', label: 'Ceremony' },
  { id: 'cocktail', label: 'Cocktail Hour' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'dancing', label: 'First Dance' },
  { id: 'portraits', label: 'Portraits' },
];

export const CHAPTER_LABEL_MAP: Record<WeddingChapter, string> = {
  ceremony: 'Ceremony',
  cocktail: 'Cocktail Hour',
  dinner: 'Dinner',
  dancing: 'First Dance',
  portraits: 'Portraits',
};

export type MediaType = 'photo' | 'video';
export type MediaSortOption = 'newest' | 'most_favorited' | 'most_discussed';

export interface PhotoRecord {
  id: string;
  albumId: string;
  imageUrl: string;
  caption: string;
  chapter: WeddingChapter;
  uploaderUid: string;
  uploaderName: string;
  uploaderAvatar: string;
  width: number;
  height: number;
  isFeatured?: boolean;
  mediaType?: MediaType;
  durationSeconds?: number;
  thumbnailUrl?: string;
  taggedNames?: string[];
  status: PhotoStatus;
  commentCount: number;
  favoritesCount: number;
  lastCommentId: string;
  activeRemovalRequestId: string;
  createdAtMs: number;
  isPreviewOnly?: boolean;
}

export interface CommentRecord {
  id: string;
  photoId: string;
  authorUid: string;
  authorName: string;
  authorAvatar: string;
  body: string;
  createdAtMs: number;
}

export interface RemovalRequestRecord {
  id: string;
  photoId: string;
  photoCaption: string;
  photoImageUrl: string;
  requestedByUid: string;
  requestedByName: string;
  reason: string;
  status: RemovalStatus;
  adminNote: string;
  resolvedByUid: string;
  createdAtMs: number;
}

export interface AlbumRecord {
  id: string;
  title: string;
  subtitle: string;
  coverImageUrl: string;
  passcodeEnabled: boolean;
  passcodeSha256: string;
  seededHighlights: boolean;
}

export interface GuestbookWishRecord {
  id: string;
  albumId: string;
  authorUid: string;
  authorName: string;
  authorAvatar: string;
  relationship: string;
  message: string;
  createdAtMs: number;
}

export interface AdminRoleRecord {
  uid: string;
  email: string;
  roleLabel: string;
  grantedBy: string;
  createdAtMs: number;
}

export interface CohostInviteRecord {
  id: string;
  email: string;
  roleLabel: string;
  invitedByUid: string;
  invitedByName: string;
  status: 'pending' | 'accepted';
  acceptedUid: string;
  createdAtMs: number;
}

export const HERO_COVER_IMAGE = '/src/assets/images/hero_wedding_couple_1796663453587.jpg';

export const CURATED_HIGHLIGHTS: Omit<PhotoRecord, 'uploaderUid' | 'createdAtMs'>[] = [
  {
    id: 'highlight-ceremony-aisle',
    albumId: ALBUM_ID,
    imageUrl: '/src/assets/images/moment_ceremony_aisle_1796663453405.jpg',
    caption: 'Exchanging vows beneath the olive trees and white garden roses as afternoon light settled over the valley.',
    chapter: 'ceremony',
    uploaderName: 'Elena & Marcus (Hosts)',
    uploaderAvatar: '',
    width: 1600,
    height: 1200,
    status: 'active',
    commentCount: 0,
    favoritesCount: 0,
    lastCommentId: '',
    activeRemovalRequestId: '',
  },
  {
    id: 'highlight-champagne-toast',
    albumId: ALBUM_ID,
    imageUrl: '/src/assets/images/moment_champagne_toast_1796663452971.jpg',
    caption: 'Friends raising coupe glasses around the courtyard champagne tower just as the bistro lights came on.',
    chapter: 'cocktail',
    uploaderName: 'Elena & Marcus (Hosts)',
    uploaderAvatar: '',
    width: 1600,
    height: 1200,
    status: 'active',
    commentCount: 0,
    favoritesCount: 0,
    lastCommentId: '',
    activeRemovalRequestId: '',
  },
  {
    id: 'highlight-first-dance',
    albumId: ALBUM_ID,
    imageUrl: '/src/assets/images/moment_first_dance_1796663453605.jpg',
    caption: 'Our first dance inside the glasshouse conservatory surrounded by family.',
    chapter: 'dancing',
    uploaderName: 'Elena & Marcus (Hosts)',
    uploaderAvatar: '',
    width: 1200,
    height: 1600,
    status: 'active',
    commentCount: 0,
    favoritesCount: 0,
    lastCommentId: '',
    activeRemovalRequestId: '',
  },
  {
    id: 'highlight-dinner-table',
    albumId: ALBUM_ID,
    imageUrl: '/src/assets/images/moment_dinner_tablescape_1796663453215.jpg',
    caption: 'Candlelit long table dinner on the terrace with wild white ranunculus and olive branches.',
    chapter: 'dinner',
    uploaderName: 'Elena & Marcus (Hosts)',
    uploaderAvatar: '',
    width: 1600,
    height: 1200,
    status: 'active',
    commentCount: 0,
    favoritesCount: 0,
    lastCommentId: '',
    activeRemovalRequestId: '',
  },
  {
    id: 'highlight-sparkler-exit',
    albumId: ALBUM_ID,
    imageUrl: '/src/assets/images/moment_sparkler_exit_1796663455026.jpg',
    caption: 'Walking out through a corridor of sparklers and laughter at midnight.',
    chapter: 'portraits',
    uploaderName: 'Elena & Marcus (Hosts)',
    uploaderAvatar: '',
    width: 1200,
    height: 1600,
    status: 'active',
    commentCount: 0,
    favoritesCount: 0,
    lastCommentId: '',
    activeRemovalRequestId: '',
  },
];

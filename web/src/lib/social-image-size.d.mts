export declare const SOCIAL_IMAGE_MAX_BYTES: number;
export declare const MEDIA_FILE_PATH: string;

export type SocialImagePost = {
	data?: Record<string, unknown> | null;
	seo?: Record<string, unknown> | null;
};
export type ReadSocialImageBytes = (value: string) => Promise<number>;

export declare function assertSocialImageBytes(bytes: number, label: string): void;
export declare function socialImageRefs(post?: SocialImagePost): Array<{ label: string; value: string }>;
export declare function checkSocialImages(
	post: SocialImagePost,
	readBytes: ReadSocialImageBytes,
): Promise<Array<{ label: string; bytes: number }>>;
export declare function emdashImageReader(
	baseUrl: string,
	token: string,
	fetchImpl?: typeof fetch,
): ReadSocialImageBytes;

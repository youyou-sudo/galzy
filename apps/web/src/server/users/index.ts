import { bffFn } from "@web/lib/bff/fn";
import type * as impl from "./../impl/users/index";

export const getUserPreferences = bffFn<typeof impl.getUserPreferences>(
	"users.getUserPreferences",
);
export const updateUserPreferences = bffFn<typeof impl.updateUserPreferences>(
	"users.updateUserPreferences",
);
export const getPublicUserProfile = bffFn<typeof impl.getPublicUserProfile>(
	"users.getPublicUserProfile",
);
export const getPublicUserLikes = bffFn<typeof impl.getPublicUserLikes>(
	"users.getPublicUserLikes",
);
export const getPublicUserTopicFavorites = bffFn<
	typeof impl.getPublicUserTopicFavorites
>("users.getPublicUserTopicFavorites");
export const getPublicUserGameFolders = bffFn<
	typeof impl.getPublicUserGameFolders
>("users.getPublicUserGameFolders");
export const getPublicUserGameFavorites = bffFn<
	typeof impl.getPublicUserGameFavorites
>("users.getPublicUserGameFavorites");

export type * from "./../impl/users/index";

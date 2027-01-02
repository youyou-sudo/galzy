import { bffFn } from "@web/lib/bff/fn";
import type * as impl from "./../impl/game/index";

export const getGameDetail =
	bffFn<typeof impl.getGameDetail>("game.getGameDetail");
export const getGameTags = bffFn<typeof impl.getGameTags>("game.getGameTags");
export const getGameRelations = bffFn<typeof impl.getGameRelations>(
	"game.getGameRelations",
);
export const getGameScreenshots = bffFn<typeof impl.getGameScreenshots>(
	"game.getGameScreenshots",
);
export const getGameCharacters = bffFn<typeof impl.getGameCharacters>(
	"game.getGameCharacters",
);
export const getCharacterInfo = bffFn<typeof impl.getCharacterInfo>(
	"game.getCharacterInfo",
);
export const getGameWalkthroughs = bffFn<typeof impl.getGameWalkthroughs>(
	"game.getGameWalkthroughs",
);
export const getWalkthroughInfo = bffFn<typeof impl.getWalkthroughInfo>(
	"game.getWalkthroughInfo",
);
export const getFileList = bffFn<typeof impl.getFileList>("game.getFileList");
export const refreshFileList = bffFn<typeof impl.refreshFileList>(
	"game.refreshFileList",
);
export const translateData =
	bffFn<typeof impl.translateData>("game.translateData");
export const dwAcConst = bffFn<typeof impl.dwAcConst>("game.dwAcConst");
export const getGameList = bffFn<typeof impl.getGameList>("game.getGameList");
export const getTotalCount =
	bffFn<typeof impl.getTotalCount>("game.getTotalCount");
export const getCritical = bffFn<typeof impl.getCritical>("game.getCritical");
export const getGameFavoriteStatus = bffFn<typeof impl.getGameFavoriteStatus>(
	"game.getGameFavoriteStatus",
);
export const toggleGameFavorite = bffFn<typeof impl.toggleGameFavorite>(
	"game.toggleGameFavorite",
);
export const getGameFavoriteFolders = bffFn<typeof impl.getGameFavoriteFolders>(
	"game.getGameFavoriteFolders",
);
export const createGameFavoriteFolder = bffFn<
	typeof impl.createGameFavoriteFolder
>("game.createGameFavoriteFolder");
export const renameGameFavoriteFolder = bffFn<
	typeof impl.renameGameFavoriteFolder
>("game.renameGameFavoriteFolder");
export const deleteGameFavoriteFolder = bffFn<
	typeof impl.deleteGameFavoriteFolder
>("game.deleteGameFavoriteFolder");
export const removeGameFromFavoriteFolder = bffFn<
	typeof impl.removeGameFromFavoriteFolder
>("game.removeGameFromFavoriteFolder");
export const getUserGameFavorites = bffFn<typeof impl.getUserGameFavorites>(
	"game.getUserGameFavorites",
);

export type * from "./../impl/game/index";

// Values used by client code. Kept identical to the impl module (types are re-exported above).
// "hot" = 综合排序（本周热度分），API 侧特殊处理、不走 Meili 静态字段。
export const GAME_SORT_KEYS = [
	"released",
	"downloads",
	"views",
	"hot",
] as const;
export const GAME_ORDER_KEYS = ["desc", "asc"] as const;

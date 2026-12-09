import { bffFn } from "@web/lib/bff/fn";
import type * as impl from "./../impl/comments/index";

export const getCmments = bffFn<typeof impl.getCmments>("comments.getCmments");
export const getLatestComments = bffFn<typeof impl.getLatestComments>("comments.getLatestComments");
export const createCmments = bffFn<typeof impl.createCmments>("comments.createCmments");
export const updateComment = bffFn<typeof impl.updateComment>("comments.updateComment");
export const deleteComment = bffFn<typeof impl.deleteComment>("comments.deleteComment");

export type * from "./../impl/comments/index";

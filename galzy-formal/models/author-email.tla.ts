// Direct check importing real pure function modules/comments/author-email.ts L30-39.
import { withEmailOnlyForSelf } from "../../apps/api/src/modules/comments/author-email.ts";
let exposed: boolean = false;
let viewerIsAuthor: boolean = false;
export const publish = (viewer: "" | "alice" | "bob", who: "alice" | "bob") => {
  const out = withEmailOnlyForSelf({ id: who, name: who, email: who + "@x", image: "" }, viewer === "" ? null : viewer);
  exposed = out !== null && "email" in out;
  viewerIsAuthor = viewer !== "" && viewer === who;
};
export const emailOnlyForSelf = () => !exposed || viewerIsAuthor;

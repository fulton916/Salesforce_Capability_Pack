// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Who is signed in: the Id of the current user. GET only. Shared by "Page details for a ticket" and "What broke since yesterday?".

const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));

/** Id of the current user. Tries the Chatter "me" resource, then the OAuth userinfo address; both are GET only.
 * Returns {id, chatter} (`chatter` is what the Chatter resource said, or null). When both fail it throws an Error that
 * carries `tries` (a sentence per try) and `errors` (what each try threw). */
export async function currentUserId(api) {
  const tries = [], errors = [];
  try {
    const me = await api.get(`/services/data/v${api.apiVersion}/chatter/users/me`);
    if (me?.id) return { id: me.id, chatter: me };
    tries.push("chatter/users/me returned no id");
  } catch (e) { errors.push(e); tries.push(`chatter/users/me: ${rawOf(e)}`); }
  try {
    const info = await api.get("/services/oauth2/userinfo");
    if (info?.user_id) return { id: info.user_id, chatter: null };
    tries.push("userinfo returned no user_id");
  } catch (e) { errors.push(e); tries.push(`userinfo: ${rawOf(e)}`); }
  throw Object.assign(new Error(tries.join("; ")), { tries, errors });
}

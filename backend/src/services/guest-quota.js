// A fixed 24-hour window starts with the first accepted request, not a page reload.
const GUEST_LIMIT = 15;
const WINDOW_SQL = "interval '24 hours'";

function createGuestQuota(query) {
  async function consumeGuest(guest) {
    const result = await query(
      `
            INSERT INTO caleb_guest_usage (guest_id, used, window_started_at)
            VALUES ($1, 1, now())
            ON CONFLICT (guest_id) DO UPDATE SET
                used = CASE WHEN caleb_guest_usage.window_started_at <= now() - ${WINDOW_SQL}
                    THEN 1 ELSE caleb_guest_usage.used + 1 END,
                window_started_at = CASE WHEN caleb_guest_usage.window_started_at <= now() - ${WINDOW_SQL}
                    THEN now() ELSE caleb_guest_usage.window_started_at END
            WHERE caleb_guest_usage.window_started_at <= now() - ${WINDOW_SQL}
                OR caleb_guest_usage.used < $2
            RETURNING used`,
      [guest, GUEST_LIMIT]
    );
    return result.rows[0]?.used ?? null;
  }
  async function guestRemaining(guest) {
    const result = await query(
      `SELECT CASE
            WHEN window_started_at <= now() - ${WINDOW_SQL} THEN 0 ELSE used END AS used
            FROM caleb_guest_usage WHERE guest_id = $1`,
      [guest]
    );
    return Math.max(0, GUEST_LIMIT - (result.rows[0]?.used || 0));
  }
  return { consumeGuest, guestRemaining };
}
module.exports = { GUEST_LIMIT, createGuestQuota };

// Public holidays, working-day counts and balances, checked against dates
// worked out by hand.

import { afterAll, describe, expect, it } from "vitest";
import { closeDb, makeUser, sql } from "./helpers";

afterAll(closeDb);

async function days(start: string, end: string, startHalf = false, endHalf = false) {
  const [row] = await sql<{ days: string }>(
    "select public.count_leave_days($1, $2, $3, $4)::text as days",
    [start, end, startHalf, endHalf],
  );
  return Number(row.days);
}

async function daysError(start: string, end: string, startHalf = false, endHalf = false) {
  try {
    await days(start, end, startHalf, endHalf);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected an error");
}

interface Balance {
  leave_type: string;
  available: string;
  pending: string;
  taken: string;
  credited: string;
  period_start: string;
  period_end: string | null;
  brought_in: string | null;
  months_credited: number | null;
  adjusted: string | null;
  booked_later: string | null;
}

async function balances(userId: string, onDate: string) {
  const rows = await sql<Balance>(
    `select leave_type, available::text, pending::text, taken::text, credited::text,
            period_start::text, period_end::text, brought_in::text, months_credited, adjusted::text,
            booked_later::text
       from private.balances($1, $2)`,
    [userId, onDate],
  );
  return Object.fromEntries(rows.map((r) => [r.leave_type, r]));
}

describe("Easter and public holidays", () => {
  it("finds Easter Sunday", async () => {
    const rows = await sql<{ y: number; d: string }>(
      "select y, public.easter_sunday(y)::text as d from unnest(array[2024, 2025, 2026, 2027, 2030]) y",
    );
    expect(rows.map((r) => r.d)).toEqual([
      "2024-03-31",
      "2025-04-20",
      "2026-04-05",
      "2027-03-28",
      "2030-04-21",
    ]);
  });

  it("lists the 2026 holidays, with Women's Day moved to Monday", async () => {
    const rows = await sql<{ day: string; name: string }>(
      "select day::text, name from public.public_holidays('2026-01-01', '2026-12-31')",
    );
    expect(rows.map((r) => r.day)).toEqual([
      "2026-01-01",
      "2026-03-21",
      "2026-04-03",
      "2026-04-06",
      "2026-04-27",
      "2026-05-01",
      "2026-06-16",
      "2026-08-09",
      "2026-08-10",
      "2026-09-24",
      "2026-12-16",
      "2026-12-25",
      "2026-12-26",
    ]);
    expect(rows.find((r) => r.day === "2026-08-10")?.name).toBe("National Women's Day (observed)");
  });

  it("includes one-off holidays the administrator adds", async () => {
    await sql("insert into public.extra_holidays (day, name) values ('2031-05-28', 'Election day')");
    try {
      expect(await days("2031-05-26", "2031-05-30")).toBe(4);
    } finally {
      await sql("delete from public.extra_holidays where day = '2031-05-28'");
    }
  });
});

describe("counting days", () => {
  it("counts a Monday-to-Friday week as 5 days", async () => {
    expect(await days("2027-01-11", "2027-01-15")).toBe(5);
  });

  it("takes half a day off for each half day", async () => {
    expect(await days("2027-01-11", "2027-01-15", true)).toBe(4.5);
    expect(await days("2027-01-11", "2027-01-15", false, true)).toBe(4.5);
    expect(await days("2027-01-11", "2027-01-15", true, true)).toBe(4);
    expect(await days("2027-01-11", "2027-01-11", true)).toBe(0.5);
    expect(await days("2027-01-11", "2027-01-11", false, true)).toBe(0.5);
  });

  it("skips weekends and public holidays", async () => {
    // Christmas Day is a Friday; the Day of Goodwill a Saturday (not moved).
    expect(await days("2026-12-21", "2026-12-31")).toBe(8);
    // Easter 2027: Good Friday 26 March, Family Day 29 March.
    expect(await days("2027-03-23", "2027-03-31")).toBe(5);
  });

  it("explains periods that cannot be booked", async () => {
    expect(await daysError("2027-01-11", "2027-01-11", true, true)).toMatch(/morning or the afternoon/);
    expect(await daysError("2027-01-16", "2027-01-18")).toMatch(/Saturday 16 January is not a working day/);
    expect(await daysError("2027-01-11", "2027-01-17")).toMatch(/Sunday 17 January is not a working day/);
    expect(await daysError("2026-12-16", "2026-12-18")).toMatch(/not a working day/);
    expect(await daysError("2027-01-15", "2027-01-11")).toMatch(/end date is before the start date/);
  });
});

describe("balances", () => {
  it("runs annual leave from the opening balance until the end of that year", async () => {
    const u = await makeUser("Annual Accrual", {
      start_date: "2020-01-06",
      opening_date: "2026-12-01",
      opening_annual: 10,
    });
    expect((await balances(u.id, "2026-12-09")).annual.available).toBe("10.00");
    // The 10 days are not carried over: 2027 starts with January's 1.25.
    expect((await balances(u.id, "2027-01-01")).annual.available).toBe("1.25");
    expect((await balances(u.id, "2027-06-15")).annual.available).toBe("7.50");

    await sql(
      `insert into public.leave_requests (user_id, leave_type, start_date, end_date, days, status)
       values ($1, 'annual', '2027-01-11', '2027-01-13', 3, 'approved'),
              ($1, 'annual', '2027-02-01', '2027-02-02', 2, 'pending'),
              ($1, 'annual', '2027-03-01', '2027-03-01', 1, 'rejected'),
              -- before the opening date: already in the opening balance
              ($1, 'annual', '2026-11-02', '2026-11-02', 1, 'approved')`,
      [u.id],
    );
    const b = (await balances(u.id, "2027-01-01")).annual;
    expect(b.available).toBe("-1.75");
    expect(b.taken).toBe("3.0");
    expect(b.pending).toBe("2.0");
    expect(b.booked_later).toBe("0");

    // Leave booked in 2027 comes out of 2027, not out of December's 10 days.
    const dec = (await balances(u.id, "2026-12-09")).annual;
    expect(dec.available).toBe("10.00");
    expect(dec.taken).toBe("0");
    expect(dec.pending).toBe("0");
    expect(dec.booked_later).toBe("5.0");
  });

  it("gives 1.25 days for every month of the current year and starts again on 1 January", async () => {
    const u = await makeUser("Calendar Year", {
      start_date: "2020-01-06",
      opening_date: "2025-12-31",
      opening_annual: 3,
    });
    await sql(
      `insert into public.leave_requests (user_id, leave_type, start_date, end_date, days, status)
       values ($1, 'annual', '2026-04-06', '2026-04-10', 5, 'approved'),
              ($1, 'annual', '2027-01-04', '2027-01-05', 2, 'approved')`,
      [u.id],
    );
    // December: 12 months x 1.25 = 15, less 5 taken. The 3 days left at the
    // end of 2025 have gone, and the 2 days in January come out of 2027.
    const dec = (await balances(u.id, "2026-12-09")).annual;
    expect(dec.months_credited).toBe(12);
    expect(dec.credited).toBe("15.00");
    expect(dec.brought_in).toBe("0.00");
    expect(dec.taken).toBe("5.0");
    expect(dec.booked_later).toBe("2.0");
    expect(dec.available).toBe("10.00");
    expect(dec.period_start).toBe("2026-01-01");
    expect(dec.period_end).toBe("2026-12-31");

    // 1 January: 2026's 10 unused days are gone; January gives 1.25, less the 2 days.
    const jan = (await balances(u.id, "2027-01-01")).annual;
    expect(jan.brought_in).toBe("0.00");
    expect(jan.months_credited).toBe(1);
    expect(jan.available).toBe("-0.75");

    // March: January to March 2027 is 3.75.
    const mar = (await balances(u.id, "2027-03-15")).annual;
    expect(mar.months_credited).toBe(3);
    expect(mar.credited).toBe("3.75");
    expect(mar.taken).toBe("2.0");
    expect(mar.available).toBe("1.75");

    // The month's days come on the 1st.
    expect((await balances(u.id, "2027-02-28")).annual.months_credited).toBe(2);
    expect((await balances(u.id, "2027-03-01")).annual.months_credited).toBe(3);
  });

  it("starts this year's months after an opening balance from this year", async () => {
    const u = await makeUser("Mid Year Opening", {
      start_date: "2019-02-04",
      opening_date: "2026-06-15",
      opening_annual: 4,
    });
    await sql(
      `insert into public.leave_adjustments (user_id, leave_type, days, reason, effective_date)
       values ($1, 'annual', 1, 'Worked a public holiday', '2026-09-24')`,
      [u.id],
    );
    // 4 on 15 June, then July to December: 6 x 1.25 = 7.5, plus 1 adjusted.
    const b = (await balances(u.id, "2026-12-09")).annual;
    expect(b.period_start).toBe("2026-06-15");
    expect(b.brought_in).toBe("4.00");
    expect(b.months_credited).toBe(6);
    expect(b.adjusted).toBe("1.00");
    expect(b.available).toBe("12.50");

    // Next year the opening balance and the adjustment no longer count.
    const next = (await balances(u.id, "2027-02-01")).annual;
    expect(next.period_start).toBe("2027-01-01");
    expect(next.brought_in).toBe("0.00");
    expect(next.adjusted).toBe("0");
    expect(next.available).toBe("2.50");
  });

  it("reads the balance of the year the leave is in", async () => {
    const rows = await sql<{ d: string }>(
      `select private.balance_date(day, '2026-12-09')::text as d
         from unnest(array['2026-12-21', '2027-01-11', '2028-03-01', '2025-12-29']::date[]) day`,
    );
    // This year: today. A later year: 1 January. An earlier year: 31 December.
    expect(rows.map((r) => r.d)).toEqual(["2026-12-09", "2027-01-01", "2028-01-01", "2025-12-31"]);
  });

  it("uses the opening balance for the current sick and family cycles only", async () => {
    const u = await makeUser("Cycle Opening", {
      start_date: "2020-01-06",
      opening_date: "2026-12-01",
      opening_sick: 25,
      opening_family: 1,
    });
    const now = await balances(u.id, "2026-12-09");
    // 36-month sick cycles from 6 Jan 2020: the current one started 6 Jan 2026.
    expect(now.sick.period_start).toBe("2026-01-06");
    expect(now.sick.period_end).toBe("2029-01-05");
    expect(now.sick.available).toBe("25.00");
    expect(now.family.period_start).toBe("2026-01-06");
    expect(now.family.period_end).toBe("2027-01-05");
    expect(now.family.available).toBe("1.00");

    // New cycles start from the full entitlement.
    expect((await balances(u.id, "2027-01-06")).family.available).toBe("3.00");
    expect((await balances(u.id, "2029-01-10")).sick.available).toBe("30.00");
  });

  it("counts sick leave and adjustments inside the cycle", async () => {
    const u = await makeUser("Sick Cycle", { start_date: "2024-03-04" });
    await sql(
      `insert into public.leave_requests (user_id, leave_type, start_date, end_date, days, status)
       values ($1, 'sick', '2026-05-04', '2026-05-05', 2, 'approved'),
              ($1, 'sick', '2027-03-08', '2027-03-08', 1, 'approved'),
              ($1, 'sick', '2026-06-01', '2026-06-01', 1, 'cancelled')`,
      [u.id],
    );
    await sql(
      `insert into public.leave_adjustments (user_id, leave_type, days, reason, effective_date)
       values ($1, 'sick', -1.5, 'Before Prop Leave', '2026-01-10')`,
      [u.id],
    );
    // Cycle 4 Mar 2024 - 3 Mar 2027: 30 - 2 - 1.5 = 26.5
    const b = (await balances(u.id, "2026-12-09")).sick;
    expect(b.available).toBe("26.50");
    expect(b.taken).toBe("2.0");
    // Next cycle: 30 - 1 (8 March 2027).
    expect((await balances(u.id, "2027-03-10")).sick.available).toBe("29.00");
  });

  it("follows the BCEA rules for new employees", async () => {
    const u = await makeUser("New Starter", { start_date: "2026-11-02" });
    const now = await balances(u.id, "2026-12-09");
    // 28 working days so far: 1 sick day per 26 days worked in the first 6 months.
    expect(now.sick.available).toBe("1");
    // No family responsibility leave in the first 4 months.
    expect(now.family.available).toBe("0");
    // Annual leave for November (their first month) and December.
    expect(now.annual.available).toBe("2.50");

    const later = await balances(u.id, "2027-05-03");
    expect(later.sick.available).toBe("30.00");
    expect(later.family.available).toBe("3.00");
    // January to May 2027: the 2.5 days left in 2026 are not carried over.
    expect(later.annual.available).toBe("6.25");
  });
});

"""Copy every table from a SQLite database into PostgreSQL.

Usage (as the clipper user, with the same settings the app uses):
    python scripts/sqlite_to_postgres.py /path/to/clipper.db postgresql://...
The target database is emptied first, so point it at a new or scratch database.
Row counts are compared after the copy; the script exits non-zero if they differ.
"""
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from clipper.db import Database  # noqa: E402


def main(src: str, dst_url: str) -> int:
    if not dst_url.startswith(("postgresql://", "postgres://")):
        print("The target must be a postgresql:// URL")
        return 2
    source = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    source.row_factory = sqlite3.Row
    tables = [r["name"] for r in source.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]

    target = Database(dst_url)  # creates the schema and the added columns
    import psycopg
    with psycopg.connect(dst_url) as conn:
        # Empty every table, parents last, so foreign keys do not block the copy.
        names = ", ".join(tables)
        conn.execute(f"TRUNCATE {names} RESTART IDENTITY CASCADE")
        conn.commit()

    failures = 0
    with psycopg.connect(dst_url) as conn:
        for table in tables:
            cols = [r["name"] for r in source.execute(f"PRAGMA table_info({table})")]
            target_cols = {r[0] for r in conn.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_name = %s", (table,))}
            cols = [c for c in cols if c in target_cols]
            if not cols:
                continue
            rows = source.execute(f"SELECT {', '.join(cols)} FROM {table}").fetchall()
            if rows:
                placeholders = ", ".join(["%s"] * len(cols))
                with conn.cursor() as cur:
                    cur.executemany(
                        f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders})",
                        [tuple(r) for r in rows])
            src_count = source.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            dst_count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            status = "ok" if src_count == dst_count else "MISMATCH"
            if status != "ok":
                failures += 1
            print(f"{status:9} {table:24} sqlite={src_count:<8} postgres={dst_count}")
        conn.commit()
    print("done" if not failures else f"{failures} table(s) differ")
    return 1 if failures else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2]))

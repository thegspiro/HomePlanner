import type { DB } from '../../db.ts';
export function readAloud(db: DB, user: string): boolean {
  return db.query<{
    read_aloud: number;
  }, [
    string
  ]>('SELECT read_aloud FROM tasks_people WHERE user_id=?').get(user)?.read_aloud === 1;
}

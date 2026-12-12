import pg from 'pg';

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const start = process.env.SEED_START_DATE ?? new Date().toISOString().slice(0, 10);
await db.query('BEGIN');
if ((await db.query('SELECT 1 FROM routes LIMIT 1')).rowCount) {
  console.log('Already seeded');
} else {
  await db.query(`
    INSERT INTO routes (name) VALUES ('Kolkata - New Jalpaiguri');
    INSERT INTO stops (code, name) VALUES ('KOAA','Kolkata'),('BWN','Barddhaman'),('BHP','Bolpur'),
      ('RPH','Rampurhat'),('MLDT','Malda Town'),('NJP','New Jalpaiguri');
    INSERT INTO vehicles (code) VALUES ('V-AM'), ('V-PM');
    INSERT INTO seats (vehicle_id, seat_no, quota)
      SELECT v.id, n, CASE WHEN n <= 28 THEN 'GENERAL' WHEN n <= 34 THEN 'LADIES' ELSE 'SENIOR' END::quota
      FROM vehicles v, generate_series(1,40) n ORDER BY v.id, n;`);
  await db.query(
    `INSERT INTO trips (route_id, vehicle_id, service_date, departs_at)
     SELECT 1, v.id, $1::date + d, ($1::date + d + CASE v.code WHEN 'V-AM' THEN time '06:00' ELSE time '18:00' END)
            AT TIME ZONE 'Asia/Kolkata'
     FROM generate_series(0,13) d, vehicles v ORDER BY d, v.id`,
    [start],
  );
  await db.query(`
    INSERT INTO trip_stops SELECT t.id, s.id, s.id FROM trips t, stops s;
    INSERT INTO trip_seats SELECT t.id, s.id, s.quota FROM trips t JOIN seats s USING (vehicle_id);`);
  console.log('Seeded 28 trips, 40 seats each');
}
await db.query('COMMIT');
await db.end();

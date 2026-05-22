require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const sql = require('mssql/msnodesqlv8');

const server   = process.env.DB_SERVER || 'THISMINE';
const database = process.env.DB_NAME   || 'AutoReport';

const config = {
  connectionString:
    `Driver={ODBC Driver 17 for SQL Server};` +
    `Server=${server};` +
    `Database=${database};` +
    `Trusted_Connection=yes;` +
    `Connection Timeout=30;`,
  driver: 'msnodesqlv8',
  requestTimeout: 60000,
  pool: { max: 10, min: 1, idleTimeoutMillis: 60000 },
};

// 프로미스 싱글턴 — 동시 요청이 들어와도 sql.connect()는 한 번만 실행됨
const poolPromise = sql.connect(config)
  .then(pool => {
    console.log('[DB] 연결 성공');
    pool.on('error', err => console.error('[DB Pool Error]', err.message));
    return pool;
  })
  .catch(err => {
    console.error('[DB] 연결 실패:', err.message);
    process.exit(1);
  });

async function getPool() {
  return poolPromise;
}

module.exports = { getPool, sql };

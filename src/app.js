require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const express      = require('express');
const cors         = require('cors');
const compression  = require('compression');
const papersRoute     = require('./routes/papers');
const categoriesRoute = require('./routes/categories');
const requestsRoute   = require('./routes/requests');

const app  = express();
const PORT = process.env.PORT || 3000;

app.use(compression());
app.use(cors());
app.use(express.json());

// 라우터
app.use('/api/papers',     papersRoute);
app.use('/api/categories', categoriesRoute);
app.use('/api/requests',   requestsRoute);

// 헬스 체크
app.get('/api/health', (_, res) => res.json({ status: 'ok', time: new Date() }));

app.listen(PORT, () => {
  console.log(`[서버] http://localhost:${PORT} 에서 실행 중`);
});

import { buildApp } from './app.js';
import { loadData } from './data.js';

const data = loadData('creators.json', 'posts.json');
const app = buildApp(data);
const port = Number(process.env.PORT ?? 3000);

app.listen({ port, host: '0.0.0.0' }).then(() => {
  console.log(`listening on http://localhost:${port}`);
  if (data.rejected.length) {
    console.warn(`skipped ${data.rejected.length} posts with an unknown creator_id`);
  }
});

import fs from 'fs';
import https from 'https';
import path from 'path';

const linksPath = './public/links.txt';
const outPath = './public/videos_metadata.json';

function extractVideoID(url) {
  const regExp = /^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
  const match = url.match(regExp);
  return (match && match[2].length === 11) ? match[2] : null;
}

const fetchTitle = (videoId) => {
  return new Promise((resolve) => {
    https.get(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${videoId}`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json.title || '');
        } catch(e) {
          resolve('');
        }
      });
    }).on('error', () => resolve(''));
  });
};

async function run() {
  console.log('Reading links.txt...');
  const text = fs.readFileSync(linksPath, 'utf8');
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
  
  const metadata = {};
  if (fs.existsSync(outPath)) {
    try {
      Object.assign(metadata, JSON.parse(fs.readFileSync(outPath, 'utf8')));
    } catch (e) {
      console.log('Error reading existing metadata, creating new.');
    }
  }

  const idsToFetch = [];
  for (const line of lines) {
    const videoId = extractVideoID(line);
    if (videoId && !metadata[videoId]) {
      idsToFetch.push(videoId);
    }
  }

  console.log(`Found ${idsToFetch.length} new videos to fetch titles for...`);

  const batchSize = 10;
  for (let i = 0; i < idsToFetch.length; i += batchSize) {
    const batch = idsToFetch.slice(i, i + batchSize);
    console.log(`Fetching batch ${i/batchSize + 1} / ${Math.ceil(idsToFetch.length/batchSize)}...`);
    
    const results = await Promise.all(batch.map(async id => {
      const title = await fetchTitle(id);
      return { id, title };
    }));

    for (const res of results) {
      if (res.title) {
        metadata[res.id] = res.title;
      }
    }
    
    // Save incrementally
    fs.writeFileSync(outPath, JSON.stringify(metadata, null, 2));
    
    // Small delay between batches
    await new Promise(r => setTimeout(r, 500));
  }

  console.log('Done fetching titles. Saved to videos_metadata.json');
}

run();

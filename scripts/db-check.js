require('dotenv').config();
const mongoose = require('mongoose');

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set in the environment.');
    process.exit(1);
  }

  await mongoose.connect(uri);

  try {
    const collections = await mongoose.connection.db.listCollections().toArray();
    const names = collections.map((c) => c.name);
    console.log('Collections:', names.join(', ') || '(none)');

    const showIndex = async (collectionName) => {
      const indexes = await mongoose.connection.db.collection(collectionName).indexes();
      console.log(`\n${collectionName} indexes:`);
      indexes.forEach((idx) => console.log(`- ${idx.name}`));
    };

    const checkList = ['members', 'webhooklogs', 'blogposts', 'sitecontents', 'contactmessages', 'adminusers', 'mediaassets', 'pageviews', 'sessions'];
    for (const name of checkList) {
      if (names.includes(name)) {
        await showIndex(name);
      } else {
        console.log(`\n${name}: missing`);
      }
    }
  } finally {
    await mongoose.disconnect();
  }
})().catch((err) => {
  console.error('DB check failed:', err.message);
  process.exit(1);
});

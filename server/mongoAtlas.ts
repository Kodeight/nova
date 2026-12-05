import { MongoClient, Db, Collection } from 'mongodb';

let client: MongoClient | null = null;
let dbInstance: Db | null = null;
let isConnected = false;

export async function getMongoDb(): Promise<Db | null> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) return null;

  if (dbInstance && isConnected) {
    return dbInstance;
  }

  try {
    if (!client) {
      client = new MongoClient(uri, {
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        maxPoolSize: 10,
      });
    }

    if (!isConnected) {
      await client.connect();
      isConnected = true;
    }

    const dbName = process.env.MONGODB_DB_NAME?.trim() || 'nova_ai';
    dbInstance = client.db(dbName);

    // Ensure collections and indexes exist
    await ensureIndexes(dbInstance);

    return dbInstance;
  } catch (err) {
    console.error('MongoDB Atlas connection error:', err instanceof Error ? err.message : err);
    isConnected = false;
    dbInstance = null;
    return null;
  }
}

async function ensureIndexes(db: Db): Promise<void> {
  try {
    await db.collection('users').createIndex({ id: 1 }, { unique: true });
    await db.collection('users').createIndex({ email: 1 }, { unique: true });

    await db.collection('sessions').createIndex({ id: 1 }, { unique: true });
    await db.collection('sessions').createIndex({ userId: 1 });

    await db.collection('projects').createIndex({ id: 1 }, { unique: true });
    await db.collection('projects').createIndex({ userId: 1 });

    await db.collection('conversations').createIndex({ id: 1 }, { unique: true });
    await db.collection('conversations').createIndex({ userId: 1, updatedAt: -1 });

    await db.collection('messages').createIndex({ id: 1 }, { unique: true });
    await db.collection('messages').createIndex({ conversationId: 1, createdAt: 1 });
    await db.collection('messages').createIndex({ userId: 1 });

    await db.collection('memories').createIndex({ id: 1 }, { unique: true });
    await db.collection('memories').createIndex({ userId: 1 });

    await db.collection('attachments').createIndex({ id: 1 }, { unique: true });
    await db.collection('attachments').createIndex({ userId: 1 });

    await db.collection('settings').createIndex({ userId: 1 }, { unique: true });
  } catch (err) {
    console.error('Failed to create MongoDB indexes:', err);
  }
}

export async function persistStoreToMongo(storeData: {
  signingSecret?: string;
  users: any[];
  sessions: any[];
  projects: any[];
  conversations: any[];
  messages: any[];
  memories: any[];
  attachments: any[];
  settingsByUser: Record<string, any>;
  providerHealth: Record<string, any>;
}): Promise<boolean> {
  const db = await getMongoDb();
  if (!db) return false;

  try {
    // Upsert signing secret & metadata
    await db.collection('metadata').updateOne(
      { key: 'app_meta' },
      { $set: { signingSecret: storeData.signingSecret, updatedAt: Date.now() } },
      { upsert: true }
    );

    // Bulk sync collections if non-empty
    const bulkUpsert = async (collName: string, items: any[]) => {
      const coll = db.collection(collName);
      if (items.length === 0) return;
      const ops = items.map((item) => ({
        updateOne: {
          filter: { id: item.id },
          update: { $set: item },
          upsert: true,
        },
      }));
      // Process in batches of 500
      for (let i = 0; i < ops.length; i += 500) {
        await coll.bulkWrite(ops.slice(i, i + 500), { ordered: false });
      }
    };

    await Promise.all([
      bulkUpsert('users', storeData.users),
      bulkUpsert('sessions', storeData.sessions),
      bulkUpsert('projects', storeData.projects),
      bulkUpsert('conversations', storeData.conversations),
      bulkUpsert('messages', storeData.messages),
      bulkUpsert('memories', storeData.memories),
      bulkUpsert('attachments', storeData.attachments),
    ]);

    // Sync settingsByUser
    const settingsColl = db.collection('settings');
    const settingsOps = Object.entries(storeData.settingsByUser).map(([userId, settings]) => ({
      updateOne: {
        filter: { userId },
        update: { $set: { userId, ...settings } },
        upsert: true,
      },
    }));
    if (settingsOps.length > 0) {
      await settingsColl.bulkWrite(settingsOps, { ordered: false });
    }

    return true;
  } catch (err) {
    console.error('Error persisting store to MongoDB Atlas:', err);
    return false;
  }
}

export async function loadStoreFromMongo(): Promise<any | null> {
  const db = await getMongoDb();
  if (!db) return null;

  try {
    const [
      metaDoc,
      users,
      sessions,
      projects,
      conversations,
      messages,
      memories,
      attachments,
      settingsDocs,
    ] = await Promise.all([
      db.collection('metadata').findOne({ key: 'app_meta' }),
      db.collection('users').find({}).toArray(),
      db.collection('sessions').find({}).toArray(),
      db.collection('projects').find({}).toArray(),
      db.collection('conversations').find({}).toArray(),
      db.collection('messages').find({}).toArray(),
      db.collection('memories').find({}).toArray(),
      db.collection('attachments').find({}).toArray(),
      db.collection('settings').find({}).toArray(),
    ]);

    const settingsByUser: Record<string, any> = {};
    for (const doc of settingsDocs) {
      const { _id, userId, ...settings } = doc;
      if (userId) {
        settingsByUser[userId] = settings;
      }
    }

    // Strip MongoDB _id from all records
    const cleanId = (arr: any[]) =>
      arr.map((doc) => {
        const { _id, ...rest } = doc;
        return rest;
      });

    return {
      signingSecret: metaDoc?.signingSecret,
      users: cleanId(users),
      sessions: cleanId(sessions),
      projects: cleanId(projects),
      conversations: cleanId(conversations),
      messages: cleanId(messages),
      memories: cleanId(memories),
      attachments: cleanId(attachments),
      settingsByUser,
      providerHealth: {},
    };
  } catch (err) {
    console.error('Error loading store from MongoDB Atlas:', err);
    return null;
  }
}

export async function upsertMongoRecord(collectionName: string, query: Record<string, any>, doc: Record<string, any>): Promise<void> {
  const db = await getMongoDb();
  if (!db) return;
  try {
    const { _id, ...clean } = doc;
    await db.collection(collectionName).updateOne(query, { $set: clean }, { upsert: true });
  } catch (err) {
    console.error(`Error upserting to MongoDB ${collectionName}:`, err);
  }
}

export async function deleteMongoRecord(collectionName: string, query: Record<string, any>): Promise<void> {
  const db = await getMongoDb();
  if (!db) return;
  try {
    await db.collection(collectionName).deleteOne(query);
  } catch (err) {
    console.error(`Error deleting from MongoDB ${collectionName}:`, err);
  }
}

import { MongoClient, Db } from 'mongodb';

let client: MongoClient | null = null;
let dbInstance: Db | null = null;
let isConnected = false;
let indexesEnsured = false;
let connectPromise: Promise<Db | null> | null = null;
let persistQueue: Promise<boolean> = Promise.resolve(true);

function resetMongoConnection(): void {
  isConnected = false;
  dbInstance = null;
  indexesEnsured = false;
}

export async function getMongoDb(): Promise<Db | null> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) return null;

  if (dbInstance && isConnected) {
    return dbInstance;
  }

  if (connectPromise) {
    return connectPromise;
  }

  connectPromise = (async () => {
    try {
      if (!client) {
        client = new MongoClient(uri, {
          connectTimeoutMS: 5000,
          serverSelectionTimeoutMS: 5000,
          socketTimeoutMS: 20000,
          maxPoolSize: 10,
        });
        client.on('close', resetMongoConnection);
        client.on('error', resetMongoConnection);
        client.on('topologyClosed', resetMongoConnection);
      }

      if (!isConnected) {
        await client.connect();
        isConnected = true;
      }

      const dbName = process.env.MONGODB_DB_NAME?.trim() || 'nova_ai';
      dbInstance = client.db(dbName);

      if (!indexesEnsured) {
        await ensureIndexes(dbInstance);
        indexesEnsured = true;
      }

      return dbInstance;
    } catch (err) {
      console.error('MongoDB Atlas connection error:', err instanceof Error ? err.message : err);
      resetMongoConnection();
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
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

async function enqueueMongoWrite(task: () => Promise<boolean>): Promise<boolean> {
  persistQueue = persistQueue.then(task, task);
  return persistQueue;
}

export async function waitForMongoPersistQueue(): Promise<boolean> {
  try {
    return await persistQueue;
  } catch {
    return false;
  }
}

export async function ensureMongoCanonicalSigningSecret(candidateSecret: string): Promise<string> {
  const db = await getMongoDb();
  if (!db) return candidateSecret;
  try {
    await db.collection('metadata').updateOne(
      { key: 'app_meta' },
      {
        $set: { updatedAt: Date.now() },
        $setOnInsert: { signingSecret: candidateSecret },
      },
      { upsert: true }
    );
    const metaDoc = await db.collection('metadata').findOne({ key: 'app_meta' });
    if (typeof metaDoc?.signingSecret === 'string' && metaDoc.signingSecret.length >= 32) {
      return metaDoc.signingSecret;
    }
    return candidateSecret;
  } catch (err) {
    console.error('Error reconciling canonical signingSecret in MongoDB:', err);
    resetMongoConnection();
    return candidateSecret;
  }
}

export function persistStoreToMongo(storeData: {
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
  const run = async (): Promise<boolean> => {
    const db = await getMongoDb();
    if (!db) return false;

    try {
      if (storeData.signingSecret) {
        await db.collection('metadata').updateOne(
          { key: 'app_meta' },
          {
            $set: { updatedAt: Date.now() },
            $setOnInsert: { signingSecret: storeData.signingSecret },
          },
          { upsert: true }
        );
      }

      const bulkUpsert = async (collName: string, items: any[]) => {
        const coll = db.collection(collName);
        if (items.length === 0) return;
        const ops = items.map((item) => {
          const { _id, ...clean } = item;
          return {
            updateOne: {
              filter: { id: clean.id },
              update: { $set: clean },
              upsert: true,
            },
          };
        });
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
      resetMongoConnection();
      return false;
    }
  };

  return enqueueMongoWrite(run);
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
    resetMongoConnection();
    return null;
  }
}

export async function fetchMongoSessionAndUser(
  sessionId: string
): Promise<{ session: any | null; user: any | null; signingSecret?: string } | null> {
  const db = await getMongoDb();
  if (!db) return null;

  try {
    const [rawSession, metaDoc] = await Promise.all([
      db.collection('sessions').findOne({ id: sessionId }),
      db.collection('metadata').findOne({ key: 'app_meta' }),
    ]);
    const signingSecret =
      typeof metaDoc?.signingSecret === 'string' && metaDoc.signingSecret.length >= 32
        ? metaDoc.signingSecret
        : undefined;
    if (!rawSession) {
      return { session: null, user: null, signingSecret };
    }
    const { _id: _sid, ...session } = rawSession;
    const rawUser = session.userId
      ? await db.collection('users').findOne({ id: session.userId })
      : null;
    let user: any = null;
    if (rawUser) {
      const { _id: _uid, ...cleanUser } = rawUser;
      user = cleanUser;
    }
    return { session, user, signingSecret };
  } catch (err) {
    console.error('Error fetching session from MongoDB:', err);
    resetMongoConnection();
    return null;
  }
}

export async function fetchMongoUserByEmail(
  email: string
): Promise<{ found: true; user: any } | { found: false } | null> {
  const db = await getMongoDb();
  if (!db) return null;

  try {
    const rawUser = await db.collection('users').findOne({ email: email.trim().toLowerCase() });
    if (!rawUser) return { found: false };
    const { _id, ...user } = rawUser;
    return { found: true, user };
  } catch (err) {
    console.error('Error fetching user by email from MongoDB:', err);
    resetMongoConnection();
    return null;
  }
}

export function upsertMongoAuthBundle(bundle: {
  signingSecret?: string;
  user?: any;
  session?: any;
  settings?: { userId: string; value: any };
}): Promise<boolean> {
  const userSnapshot = bundle.user ? { ...bundle.user } : undefined;
  const sessionSnapshot = bundle.session
    ? {
        ...bundle.session,
        retiredHashes: Array.isArray(bundle.session.retiredHashes)
          ? [...bundle.session.retiredHashes]
          : [],
      }
    : undefined;
  const settingsSnapshot = bundle.settings
    ? { userId: bundle.settings.userId, value: { ...bundle.settings.value } }
    : undefined;
  const secretSnapshot = bundle.signingSecret;

  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;

    try {
      const tasks: Promise<unknown>[] = [];
      if (secretSnapshot) {
        tasks.push(
          db.collection('metadata').updateOne(
            { key: 'app_meta' },
            {
              $set: { updatedAt: Date.now() },
              $setOnInsert: { signingSecret: secretSnapshot },
            },
            { upsert: true }
          )
        );
      }
      if (userSnapshot) {
        const { _id, ...cleanUser } = userSnapshot;
        tasks.push(
          db.collection('users').updateOne(
            { id: cleanUser.id },
            { $set: cleanUser },
            { upsert: true }
          )
        );
      }
      if (sessionSnapshot) {
        const { _id, ...cleanSession } = sessionSnapshot;
        tasks.push(
          db.collection('sessions').updateOne(
            { id: cleanSession.id },
            { $set: cleanSession },
            { upsert: true }
          )
        );
      }
      if (settingsSnapshot) {
        tasks.push(
          db.collection('settings').updateOne(
            { userId: settingsSnapshot.userId },
            { $set: { userId: settingsSnapshot.userId, ...settingsSnapshot.value } },
            { upsert: true }
          )
        );
      }
      await Promise.all(tasks);
      return true;
    } catch (err) {
      console.error('Error upserting auth bundle to MongoDB:', err);
      resetMongoConnection();
      return false;
    }
  });
}

export function deleteMongoUserCascade(userId: string): Promise<boolean> {
  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;

    try {
      await Promise.all([
        db.collection('users').deleteOne({ id: userId }),
        db.collection('sessions').deleteMany({ userId }),
        db.collection('projects').deleteMany({ userId }),
        db.collection('conversations').deleteMany({ userId }),
        db.collection('messages').deleteMany({ userId }),
        db.collection('memories').deleteMany({ userId }),
        db.collection('attachments').deleteMany({ userId }),
        db.collection('settings').deleteOne({ userId }),
      ]);
      return true;
    } catch (err) {
      console.error('Error deleting user cascade from MongoDB:', err);
      resetMongoConnection();
      return false;
    }
  });
}

export function upsertMongoRecord(
  collectionName: string,
  query: Record<string, any>,
  doc: Record<string, any>
): Promise<boolean> {
  const { _id, ...snapshot } = doc;
  const querySnapshot = { ...query };
  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;
    try {
      await db.collection(collectionName).updateOne(querySnapshot, { $set: snapshot }, { upsert: true });
      return true;
    } catch (err) {
      console.error(`Error upserting to MongoDB ${collectionName}:`, err);
      resetMongoConnection();
      return false;
    }
  });
}

export function updateMongoMany(
  collectionName: string,
  query: Record<string, any>,
  setFields: Record<string, any>
): Promise<boolean> {
  const querySnapshot = { ...query };
  const setSnapshot = { ...setFields };
  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;
    try {
      await db.collection(collectionName).updateMany(querySnapshot, { $set: setSnapshot });
      return true;
    } catch (err) {
      console.error(`Error updating MongoDB ${collectionName}:`, err);
      resetMongoConnection();
      return false;
    }
  });
}

export function deleteMongoRecord(
  collectionName: string,
  query: Record<string, any>
): Promise<boolean> {
  const querySnapshot = { ...query };
  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;
    try {
      await db.collection(collectionName).deleteOne(querySnapshot);
      return true;
    } catch (err) {
      console.error(`Error deleting from MongoDB ${collectionName}:`, err);
      resetMongoConnection();
      return false;
    }
  });
}

export function deleteMongoMany(
  collectionName: string,
  query: Record<string, any>
): Promise<boolean> {
  const querySnapshot = { ...query };
  return enqueueMongoWrite(async () => {
    const db = await getMongoDb();
    if (!db) return false;
    try {
      await db.collection(collectionName).deleteMany(querySnapshot);
      return true;
    } catch (err) {
      console.error(`Error deleting many from MongoDB ${collectionName}:`, err);
      resetMongoConnection();
      return false;
    }
  });
}

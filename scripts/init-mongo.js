import mongoose from 'mongoose'

const uri = new URL(process.env.MONGO_URI)
if (uri.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(uri.hostname) ||
    uri.port !== '27018' || uri.searchParams.get('replicaSet') !== 'applytrack' ||
    uri.pathname !== '/applytrack_dev') {
  throw new Error('This command only initializes the dedicated ApplyTrack local server on port 27018.')
}
const client = new mongoose.mongo.MongoClient('mongodb://127.0.0.1:27018/?directConnection=true', {
  serverSelectionTimeoutMS: 5000,
})
try {
  const admin = client.db('admin')
  try {
    await admin.command({ replSetInitiate: { _id: 'applytrack', members: [{ _id: 0, host: '127.0.0.1:27018' }] } })
  } catch (error) {
    if (error.codeName !== 'AlreadyInitialized') throw error
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const hello = await admin.command({ hello: 1 })
    if (hello.isWritablePrimary && hello.setName === 'applytrack') {
      console.log('ApplyTrack replica set is writable.')
      break
    }
    if (attempt === 29) throw new Error('Replica set did not elect a primary.')
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
} finally {
  await client.close()
}

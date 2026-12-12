// const mongoose = require('mongoose');

// const connectDB = async () => {
//   try {
//     const conn = await mongoose.connect(process.env.MONGODB_URI, {
//       useNewUrlParser: true,
//       useUnifiedTopology: true,
//     });

//     console.log(`MongoDB Connected: ${conn.connection.host}`);
    
//     // Handle connection events
//     mongoose.connection.on('error', (err) => {
//       console.error('MongoDB connection error:', err);
//     });

//     mongoose.connection.on('disconnected', () => {
//       console.log('MongoDB disconnected');
//     });

//     // Graceful shutdown
//     process.on('SIGINT', async () => {
//       await mongoose.connection.close();
//       console.log('MongoDB connection closed through app termination');
//       process.exit(0);
//     });

//   } catch (error) {
//     console.error('Error connecting to MongoDB:', error);
//     process.exit(1);
//   }
// };

// module.exports = connectDB; 


const mongoose = require("mongoose");

let connectionPromise = null;

const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(process.env.MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
      })
      .then((db) => {
        console.log(`MongoDB Connected: ${db.connection.host}`);
        return db;
      })
      .catch((err) => {
        connectionPromise = null;
        console.error("MongoDB Error:", err);
        throw err;
      });
  }

  return connectionPromise;
};

module.exports = connectDB;

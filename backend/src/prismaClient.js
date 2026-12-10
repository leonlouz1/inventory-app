const { PrismaClient } = require("@prisma/client");

// Prisma cancels a transaction after 5 seconds by default. On the live server
// every query is a round trip to the database, so steps that loop over many
// lines (receiving a container, shipping an order, bulk transfers) can run
// past that and fail with "Internal server error". Give them a minute.
const prisma = new PrismaClient({
  transactionOptions: { timeout: 60000, maxWait: 10000 },
});

module.exports = prisma;

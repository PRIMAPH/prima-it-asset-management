// Offline test safeguard: never read application credentials or connect to MySQL.
const mysql = require('mysql2/promise');
const blocked = () => { throw new Error('Database connections are disabled in the offline test suite.'); };
mysql.createConnection = blocked;
mysql.createPool = blocked;

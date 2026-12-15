-- Separate database for the automated test suite, so tests never touch demo data.
CREATE DATABASE IF NOT EXISTS heron_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL PRIVILEGES ON heron_test.* TO 'heron'@'%';
FLUSH PRIVILEGES;

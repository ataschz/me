CREATE TABLE staff (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
INSERT INTO staff (user_id) SELECT id FROM "user" WHERE username = 'ataschz';
CREATE TABLE visit (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  minutes INTEGER NOT NULL,
  orders INTEGER NOT NULL,
  mobile INTEGER NOT NULL,
  PRIMARY KEY (day, user_id)
);
CREATE INDEX visit_user ON visit (user_id, day);
CREATE TABLE tally (
  day TEXT NOT NULL,
  what TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, what)
);
CREATE TABLE pace (
  day TEXT NOT NULL,
  scene TEXT NOT NULL,
  mobile INTEGER NOT NULL,
  gpu TEXT NOT NULL,
  seconds INTEGER NOT NULL,
  fps REAL NOT NULL,
  low REAL NOT NULL,
  cap INTEGER NOT NULL,
  work REAL NOT NULL,
  ping INTEGER NOT NULL
);
CREATE INDEX pace_day ON pace (day);
CREATE TABLE fault (
  day TEXT NOT NULL,
  text TEXT NOT NULL,
  n INTEGER NOT NULL,
  last INTEGER NOT NULL,
  PRIMARY KEY (day, text)
);

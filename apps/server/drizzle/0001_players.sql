CREATE TABLE `players` (
	`xuid` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	`play_seconds` integer DEFAULT 0 NOT NULL
);

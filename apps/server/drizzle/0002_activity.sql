CREATE TABLE `activity` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`user` text,
	`action` text NOT NULL,
	`params` text DEFAULT '{}' NOT NULL
);

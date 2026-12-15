CREATE TABLE `meta_lead_webhook_jobs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `pageId` varchar(64) NOT NULL,
  `metaLeadId` varchar(128) NOT NULL,
  `formId` varchar(64),
  `adId` varchar(64),
  `adgroupId` varchar(64),
  `createdTime` int,
  `attempts` int NOT NULL DEFAULT 0,
  `nextAttemptAt` timestamp NOT NULL DEFAULT (now()),
  `processedAt` timestamp,
  `lastError` varchar(500),
  `createdAt` timestamp NOT NULL DEFAULT (now()),
  `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `meta_lead_webhook_jobs_id` PRIMARY KEY(`id`),
  CONSTRAINT `meta_lead_webhook_page_lead_unique` UNIQUE(`pageId`,`metaLeadId`),
  KEY `meta_lead_webhook_pending_idx` (`processedAt`,`nextAttemptAt`)
);

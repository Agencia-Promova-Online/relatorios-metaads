ALTER TABLE `meta_leads`
  ADD COLUMN `contactKey` varchar(64) NULL;
--> statement-breakpoint
ALTER TABLE `meta_lead_events`
  ADD COLUMN `sourceMetaLeadId` varchar(128) NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `meta_lead_events_owner_source_unique`
  ON `meta_lead_events` (`ownerOpenId`, `sourceMetaLeadId`);
--> statement-breakpoint
CREATE INDEX `meta_lead_events_owner_lead_idx`
  ON `meta_lead_events` (`ownerOpenId`, `leadId`);

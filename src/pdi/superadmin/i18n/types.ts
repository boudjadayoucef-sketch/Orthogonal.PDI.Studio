/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-02 (WORKFLOW 4.3)
 * Contrats typés d'internationalisation EN (défaut) / FR pour la console Super Admin.
 * Ne modifie jamais les identifiants de données, rôles, statuts ou permissions.
 * ============================================================================
 */

export type SuperAdminLocale = "en" | "fr";

export interface SuperAdminTranslationDictionary {
  readonly "lang.label": string;
  readonly "lang.en": string;
  readonly "lang.fr": string;

  readonly "section.pendingBadge": string;
  readonly "section.sa01Badge": string;
  readonly "section.sa02Badge": string;
  readonly "section.requiredCapability": string;
  readonly "section.targetSource": string;

  readonly "common.refresh": string;
  readonly "common.refreshing": string;
  readonly "common.retry": string;
  readonly "common.loading": string;
  readonly "common.all": string;
  readonly "common.search": string;
  readonly "common.previous": string;
  readonly "common.next": string;
  readonly "common.pageOf": string;
  readonly "common.totalResults": string;
  readonly "common.close": string;
  readonly "common.confirm": string;
  readonly "common.cancel": string;
  readonly "common.none": string;
  readonly "common.noReason": string;

  readonly "users.title": string;
  readonly "users.subtitle": string;
  readonly "users.searchPlaceholder": string;
  readonly "users.filterRole": string;
  readonly "users.filterStatus": string;
  readonly "users.sortBy": string;
  readonly "users.sortCreatedAt": string;
  readonly "users.sortLastLogin": string;
  readonly "users.sortEmail": string;
  readonly "users.sortName": string;
  readonly "users.sortDirDesc": string;
  readonly "users.sortDirAsc": string;
  readonly "users.loading": string;
  readonly "users.empty": string;
  readonly "users.errorTitle": string;
  readonly "users.colUser": string;
  readonly "users.colRole": string;
  readonly "users.colStatus": string;
  readonly "users.colPlan": string;
  readonly "users.colSubscription": string;
  readonly "users.colLastLogin": string;
  readonly "users.colActions": string;
  readonly "users.protectedBadge": string;
  readonly "users.inspect": string;
  readonly "users.suspend": string;
  readonly "users.reactivate": string;
  readonly "users.disable": string;
  readonly "users.revoke": string;
  readonly "users.changeRole": string;
  readonly "users.reasonLabel": string;
  readonly "users.reasonPlaceholder": string;
  readonly "users.confirmStatusTitle": string;
  readonly "users.confirmRoleTitle": string;
  readonly "users.mutationSuccess": string;
  readonly "users.protectedNotice": string;
  readonly "users.noSubscription": string;
  readonly "users.detailTitle": string;
  readonly "users.detailCompany": string;
  readonly "users.detailLocation": string;
  readonly "users.detailLoginCount": string;
  readonly "users.detailProjectsCount": string;
  readonly "users.detailStorageUsed": string;
  readonly "users.detailRecentLogins": string;
  readonly "users.detailRecentUsage": string;

  readonly "loginJournal.title": string;
  readonly "loginJournal.subtitle": string;
  readonly "loginJournal.searchPlaceholder": string;
  readonly "loginJournal.filterStatus": string;
  readonly "loginJournal.filterRole": string;
  readonly "loginJournal.filterFrom": string;
  readonly "loginJournal.filterTo": string;
  readonly "loginJournal.loading": string;
  readonly "loginJournal.empty": string;
  readonly "loginJournal.errorTitle": string;
  readonly "loginJournal.colOccurredAt": string;
  readonly "loginJournal.colUser": string;
  readonly "loginJournal.colRole": string;
  readonly "loginJournal.colStatus": string;
  readonly "loginJournal.colIp": string;
  readonly "loginJournal.colDevice": string;
  readonly "loginJournal.statusSuccess": string;
  readonly "loginJournal.statusFailed": string;
  readonly "loginJournal.schemaNotice": string;

  readonly "usage.title": string;
  readonly "usage.subtitle": string;
  readonly "usage.searchPlaceholder": string;
  readonly "usage.filterModule": string;
  readonly "usage.filterFrom": string;
  readonly "usage.filterTo": string;
  readonly "usage.loading": string;
  readonly "usage.empty": string;
  readonly "usage.errorTitle": string;
  readonly "usage.kpiTotalEvents": string;
  readonly "usage.kpiDistinctUsers": string;
  readonly "usage.kpiDistinctModules": string;
  readonly "usage.moduleBreakdownTitle": string;
  readonly "usage.topUsersTitle": string;
  readonly "usage.eventsTableTitle": string;
  readonly "usage.colOccurredAt": string;
  readonly "usage.colUser": string;
  readonly "usage.colModule": string;
  readonly "usage.colAction": string;
  readonly "usage.colDetails": string;
  readonly "usage.colProfilePlan": string;
  readonly "usage.colProjectsStorage": string;
  readonly "usage.colEventsCount": string;
  readonly "usage.schemaNotice": string;
}

export type SuperAdminTranslationKey = keyof SuperAdminTranslationDictionary;

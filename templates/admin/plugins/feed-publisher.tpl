<div class="acp-page-container feed-publisher" data-level="{level}" data-plugin-id="{pluginId}">
	<div class="d-flex border-bottom py-2 m-0 sticky-top acp-page-main-header align-items-center justify-content-between flex-wrap gap-2">
		<div>
			<h4 class="fw-bold tracking-tight mb-0">{{tx("feed-publisher:title")}}</h4>
			<span class="text-xs text-secondary">v{version} · {{tx(levelLabel)}}</span>
		</div>
	</div>

	<div class="fp-banners">
		<div class="alert alert-danger {{{ if !state.wiped }}}d-none{{{ end }}}" data-banner="wiped">
			<i class="fa fa-trash"></i> {{tx("feed-publisher:banner.wiped")}}
		</div>
		<div class="alert alert-warning {{{ if !state.paused }}}d-none{{{ end }}}" data-banner="paused">
			<i class="fa fa-pause"></i> {{tx("feed-publisher:banner.paused")}}
		</div>
		<div class="alert alert-info {{{ if !state.testMode }}}d-none{{{ end }}}" data-banner="test">
			<i class="fa fa-flask"></i> {{tx("feed-publisher:banner.test-mode")}}
		</div>
		{{{ if isManager }}}
		<div class="alert alert-warning {{{ if (disk.banner != "warning") }}}d-none{{{ end }}}" data-disk-banner="warning">
			<i class="fa fa-hard-drive"></i> <span data-disk-text>{{tx("feed-publisher:banner.disk-warning", disk.freeGb, disk.keepGb)}}</span>
		</div>
		<div class="alert alert-danger {{{ if (disk.banner != "stopped") }}}d-none{{{ end }}}" data-disk-banner="stopped">
			<i class="fa fa-hard-drive"></i> <span data-disk-text>{{tx("feed-publisher:banner.disk-stopped", disk.freeGb, disk.keepGb)}}</span>
		</div>
		<div class="alert alert-danger {{{ if (disk.banner != "unknown") }}}d-none{{{ end }}}" data-disk-banner="unknown">
			<i class="fa fa-hard-drive"></i> <span data-disk-text>{{tx("feed-publisher:banner.disk-unknown")}}</span>
		</div>
		{{{ end }}}
		{{{ if compatWarning }}}
		<div class="alert alert-warning" data-banner="compat">
			<i class="fa fa-triangle-exclamation"></i> {{{ if compatMissing }}}{{tx("feed-publisher:banner.compat-features", compat.version)}}{{{ else }}}{{tx("feed-publisher:banner.compat", compat.version)}}{{{ end }}}
			{{{ if compat.missingRequired.length }}}<div class="text-sm mt-1">{{tx("feed-publisher:banner.compat-missing")}} <code>{compat.missingRequired}</code></div>{{{ end }}}
			{{{ if compat.missingOptional.length }}}<div class="text-sm mt-1">{{tx("feed-publisher:banner.compat-optional")}} <code>{compat.missingOptional}</code></div>{{{ end }}}
		</div>
		{{{ end }}}
	</div>

	<ul class="nav nav-pills fp-tabs flex-wrap" role="tablist" id="fp-tabs">
		<li class="nav-item" role="presentation">
			<button class="nav-link active" data-bs-toggle="tab" data-bs-target="#fp-dashboard" type="button" role="tab" data-load="dashboard">
				<i class="fa fa-gauge"></i> {{tx("feed-publisher:tab.dashboard")}}
			</button>
		</li>
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-queue" type="button" role="tab" data-load="queue">
				<i class="fa fa-inbox"></i> {{tx("feed-publisher:tab.queue")}}
			</button>
		</li>
		{{{ if isManager }}}
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-feeds" type="button" role="tab" data-load="feeds">
				<i class="fa fa-rss"></i> {{tx("feed-publisher:tab.feeds")}}
			</button>
		</li>
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-templates" type="button" role="tab" data-load="templates">
				<i class="fa fa-file-lines"></i> {{tx("feed-publisher:tab.templates")}}
			</button>
		</li>
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-settings" type="button" role="tab" data-load="settings">
				<i class="fa fa-sliders"></i> {{tx("feed-publisher:tab.settings")}}
			</button>
		</li>
		{{{ end }}}
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-journal" type="button" role="tab" data-load="journal">
				<i class="fa fa-list"></i> {{tx("feed-publisher:tab.journal")}}
			</button>
		</li>
		{{{ if isAdmin }}}
		<li class="nav-item" role="presentation">
			<button class="nav-link" data-bs-toggle="tab" data-bs-target="#fp-access" type="button" role="tab" data-load="access">
				<i class="fa fa-user-shield"></i> {{tx("feed-publisher:tab.access")}}
			</button>
		</li>
		{{{ end }}}
	</ul>

	<div class="tab-content">
		<!-- IMPORT admin/plugins/feed-publisher/dashboard.tpl -->
		<!-- IMPORT admin/plugins/feed-publisher/queue.tpl -->
		<!-- IMPORT admin/plugins/feed-publisher/templates-tab.tpl -->
		{{{ if isManager }}}
		<!-- IMPORT admin/plugins/feed-publisher/feeds.tpl -->
		<!-- IMPORT admin/plugins/feed-publisher/settings.tpl -->
		{{{ end }}}
		<!-- IMPORT admin/plugins/feed-publisher/journal.tpl -->
		{{{ if isAdmin }}}
		<!-- IMPORT admin/plugins/feed-publisher/access.tpl -->
		{{{ end }}}
	</div>

	<!-- Shown once the page has gone down by about one screen (public/bar.js). -->
	<button class="btn fp-to-top" type="button" data-to-top aria-label="{{tx("feed-publisher:to-top")}}"><i class="fa fa-arrow-up"></i></button>
</div>

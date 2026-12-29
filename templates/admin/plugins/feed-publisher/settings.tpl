<div class="tab-pane fade" id="fp-settings" role="tabpanel">
	<form class="fp-settings-form" autocomplete="off" novalidate>
		<div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
			<p class="text-sm text-secondary mb-0">{{tx("feed-publisher:settings.intro")}}</p>
			<button class="btn btn-primary btn-sm fw-semibold ms-auto" data-action="save-settings" type="button">
				<i class="fa fa-floppy-disk"></i> {{tx("feed-publisher:settings.save")}}
			</button>
		</div>

		<!-- Publishing accounts: managed by its own buttons, outside the settings form values. -->
		<div class="card mb-3" data-bots-card>
			<div class="card-header fw-semibold">{{tx("feed-publisher:bots.title")}}</div>
			<div class="card-body">
				<p class="text-sm text-secondary">{{tx("feed-publisher:bots.intro")}}</p>
				<p class="text-xs text-secondary"><i class="fa fa-circle-info"></i> {{tx("feed-publisher:bots.saved-at-once")}}</p>
				<div data-bots-list class="mb-3"></div>
				{{{ if isAdmin }}}
				<div class="input-group input-group-sm fp-bot-add">
					<input class="form-control" type="text" maxlength="100" autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore data-bots-username placeholder="{{tx("feed-publisher:bots.username")}}">
					<select class="form-select" data-bots-new-level>
						<option value="publish">{{tx("feed-publisher:bots.level.publish")}}</option>
						<option value="manage">{{tx("feed-publisher:bots.level.manage")}}</option>
					</select>
					<button class="btn btn-primary" type="button" data-bots-add>{{tx("feed-publisher:access.add")}}</button>
				</div>
				{{{ else }}}
				<p class="text-sm text-secondary mb-0" data-bots-admin-only><i class="fa fa-lock"></i> {{tx("feed-publisher:bots.admin-only")}}</p>
				{{{ end }}}
			</div>
		</div>

		{{{ each sections }}}
		<div class="card mb-3" role="group" aria-labelledby="fp-section-{./section}" data-section="{./section}">
			<div class="card-header fw-semibold" id="fp-section-{./section}">{{tx(./label)}}</div>
			<div class="card-body">
				{{{ each ./fields }}}
				<div class="mb-3 fp-field" data-field="{./key}">
					{{{ if ./isBool }}}
					<div class="form-check form-switch">
						<input class="form-check-input" type="checkbox" id="fp-{./key}" name="{./key}" data-type="bool" {{{ if ./checked }}}checked{{{ end }}}>
						<label class="form-check-label" for="fp-{./key}">{{tx(./labelKey)}}</label>
					</div>
					{{{ end }}}
					{{{ if ./isInt }}}
					<label class="form-label text-sm fw-semibold mb-1" for="fp-{./key}">{{tx(./labelKey)}}</label>
					<input class="form-control form-control-sm fp-input-number" type="number" id="fp-{./key}" name="{./key}" data-type="int" value="{./value}" min="{./min}" max="{./max}" step="1" required>
					<div class="form-text">{{tx("feed-publisher:settings.range", ./min, ./max, ./defaultValue)}}</div>
					{{{ end }}}
					{{{ if ./isEnum }}}
					<label class="form-label text-sm fw-semibold mb-1" for="fp-{./key}">{{tx(./labelKey)}}</label>
					<select class="form-select form-select-sm" id="fp-{./key}" name="{./key}" data-type="enum">
						{{{ each ./options }}}
						<option value="{./value}" {{{ if ./selected }}}selected{{{ end }}}>{{tx(./label)}}</option>
						{{{ end }}}
					</select>
					{{{ end }}}
					{{{ if ./isString }}}
					<label class="form-label text-sm fw-semibold mb-1" for="fp-{./key}">{{tx(./labelKey)}}</label>
					<input class="form-control form-control-sm" type="text" id="fp-{./key}" name="{./key}" data-type="string" value="{./value}" maxlength="{./maxLength}">
					{{{ end }}}
					<div class="form-text">{{tx(./helpKey)}}</div>
				</div>
				{{{ end }}}
			</div>
		</div>
		{{{ end }}}
	</form>

	<!-- Backup of the configuration (0.5.7): its own buttons, outside the settings form. -->
	<div class="card mb-3" data-config-card>
		<div class="card-header fw-semibold">{{tx("feed-publisher:config.title")}}</div>
		<div class="card-body">
			<p class="text-sm text-secondary mb-2">{{tx("feed-publisher:config.intro")}}</p>
			<p class="text-xs text-secondary"><i class="fa fa-lock"></i> {{tx("feed-publisher:config.private")}}</p>
			<div class="d-flex flex-wrap gap-2">
				<button class="btn btn-light btn-sm" type="button" data-config-action="export">
					<i class="fa fa-file-export"></i> {{tx("feed-publisher:config.export")}}
				</button>
				<label class="btn btn-light btn-sm mb-0" tabindex="0" role="button" data-config-choose>
					<i class="fa fa-file-import"></i> {{tx("feed-publisher:config.import")}}
					<input type="file" class="d-none" accept=".json,application/json" data-config-file>
				</label>
			</div>
			<div class="d-none mt-3 border-top pt-3" data-config-preview></div>
		</div>
	</div>

	{{{ if isAdmin }}}
	<div class="card border-danger mb-3">
		<div class="card-header fw-semibold text-danger"><i class="fa fa-skull-crossbones"></i> {{tx("feed-publisher:danger.title")}}</div>
		<div class="card-body text-sm">
			<p>{{tx("feed-publisher:danger.wipe-text")}}</p>
			<button class="btn btn-sm btn-danger" data-action="wipe" type="button">
				<i class="fa fa-trash"></i> {{tx("feed-publisher:danger.wipe")}}
			</button>
			<div class="mt-3 d-none" data-wipe-result></div>
		</div>
	</div>
	{{{ end }}}
	<!-- Same button as at the top: no need to go back up. -->
	<div class="d-flex justify-content-end mb-3">
		<button class="btn btn-primary btn-sm fw-semibold" data-action="save-settings" type="button">
			<i class="fa fa-floppy-disk"></i> {{tx("feed-publisher:settings.save")}}
		</button>
	</div>
</div>

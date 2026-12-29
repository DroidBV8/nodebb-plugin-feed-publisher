<div class="tab-pane fade show active" id="fp-dashboard" role="tabpanel">
	<div class="row g-3">
		<div class="col-12 col-lg-6">
			<div class="card">
				<div class="card-header fw-semibold">{{tx("feed-publisher:dashboard.state")}}</div>
				<div class="card-body">
					<div class="d-flex flex-wrap gap-2 mb-3">
						<span class="badge text-bg-{{{ if state.paused }}}warning{{{ else }}}success{{{ end }}}" data-state="paused">
							{{{ if state.paused }}}{{tx("feed-publisher:dashboard.paused")}}{{{ else }}}{{tx("feed-publisher:dashboard.running")}}{{{ end }}}
						</span>
						<span class="badge text-bg-{{{ if state.testMode }}}info{{{ else }}}secondary{{{ end }}}" data-state="test">
							{{{ if state.testMode }}}{{tx("feed-publisher:dashboard.test-on")}}{{{ else }}}{{tx("feed-publisher:dashboard.test-off")}}{{{ end }}}
						</span>
					</div>
					{{{ if isManager }}}
					<!-- One button per switch: the script shows the one that matches the state. -->
					<div class="d-flex flex-wrap gap-2 {{{ if state.wiped }}}d-none{{{ end }}}" data-controls>
						<button class="btn btn-sm btn-warning {{{ if state.paused }}}d-none{{{ end }}}" data-action="control" data-value="pause" data-show-when="running" type="button">
							<i class="fa fa-pause"></i> {{tx("feed-publisher:dashboard.pause")}}
						</button>
						<button class="btn btn-sm btn-success {{{ if !state.paused }}}d-none{{{ end }}}" data-action="control" data-value="resume" data-show-when="paused" type="button">
							<i class="fa fa-play"></i> {{tx("feed-publisher:dashboard.resume")}}
						</button>
						<button class="btn btn-sm btn-outline-info {{{ if state.testMode }}}d-none{{{ end }}}" data-action="control" data-value="test-on" data-show-when="test-off" type="button">
							<i class="fa fa-flask"></i> {{tx("feed-publisher:dashboard.test-enable")}}
						</button>
						<button class="btn btn-sm btn-info {{{ if !state.testMode }}}d-none{{{ end }}}" data-action="control" data-value="test-off" data-show-when="test-on" type="button">
							<i class="fa fa-flask"></i> {{tx("feed-publisher:dashboard.test-disable")}}
						</button>
					</div>
					<p class="text-sm text-secondary mt-3 mb-0">{{tx("feed-publisher:dashboard.control-help")}}</p>
					{{{ end }}}
				</div>
			</div>
		</div>

		{{{ if isManager }}}
		<!-- The tallest card on the left of a wide screen; on a narrow one, the state and its buttons stay first. -->
		<div class="col-12 col-lg-6 order-lg-first">
			<div class="card">
				<div class="card-header fw-semibold d-flex justify-content-between align-items-center">
					{{tx("feed-publisher:dashboard.usage")}}
					<button class="btn btn-sm btn-light" data-action="refresh-usage" type="button"><i class="fa fa-rotate"></i></button>
				</div>
				<div class="card-body" id="fp-usage">
					<dl class="row mb-0 text-sm">
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-keys")}}</dt>
						<dd class="col-5" data-usage="keyCount">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-audit")}}</dt>
						<dd class="col-5" data-usage="audit">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-feeds")}}</dt>
						<dd class="col-5" data-usage="feeds">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-images")}}</dt>
						<dd class="col-5" data-usage="images">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-disk")}}</dt>
						<dd class="col-5" data-usage="disk">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-disk-keep")}}</dt>
						<dd class="col-5" data-usage="disk-keep">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-hosting")}}</dt>
						<dd class="col-5" data-usage="hosting">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-cache")}}</dt>
						<dd class="col-5" data-usage="cache">-</dd>
						<dt class="col-7">{{tx("feed-publisher:dashboard.usage-cache-mb")}}</dt>
						<dd class="col-5" data-usage="cache-mb">-</dd>
					</dl>
					<p class="text-xs text-secondary mt-2 mb-0">{{tx("feed-publisher:dashboard.usage-process")}}</p>
					<p class="text-xs text-secondary mt-1 mb-0">{{tx("feed-publisher:dashboard.usage-audit-note")}}</p>
					<div class="alert alert-warning mt-3 mb-0 d-none" data-usage="alert">{{tx("feed-publisher:dashboard.usage-alert")}}</div>
				</div>
			</div>
		</div>
		{{{ end }}}

		<div class="col-12">
			<div class="card">
				<div class="card-header fw-semibold d-flex justify-content-between align-items-center">
					{{tx("feed-publisher:dashboard.queue")}}
					<button class="btn btn-sm btn-light" type="button" data-open-tab="queue">{{tx("feed-publisher:dashboard.queue-open")}}</button>
				</div>
				<div class="card-body">
					<div class="row g-2 text-center fp-counters" data-item-counts>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="new">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:queue.status.new")}}</div></div>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="held">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:queue.status.held")}}</div></div>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="scheduled">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:queue.status.scheduled")}}</div></div>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="publishedToday">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:dashboard.published-today")}}</div></div>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="publishedWeek">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:dashboard.published-week")}}</div></div>
						<div class="col-6 col-md"><div class="fs-4 fw-semibold" data-counter="failed">-</div><div class="text-xs text-secondary">{{tx("feed-publisher:queue.status.failed")}}</div></div>
					</div>
				</div>
			</div>
		</div>

		{{{ if isManager }}}
		<div class="col-12">
			<div class="card">
				<div class="card-header fw-semibold d-flex justify-content-between align-items-center">
					{{tx("feed-publisher:dashboard.feeds")}}
					<button class="btn btn-sm btn-light" type="button" data-open-tab="feeds">{{tx("feed-publisher:dashboard.feeds-open")}}</button>
				</div>
				<div class="card-body text-sm" data-feed-summary>-</div>
			</div>
		</div>
		{{{ end }}}

		<div class="col-12">
			<div class="card">
				<div class="card-header fw-semibold">{{tx("feed-publisher:dashboard.about")}}</div>
				<div class="card-body text-sm">
					<p class="mb-2">{{tx("feed-publisher:dashboard.about-text")}}</p>
					<p class="mb-0 text-secondary">{{tx("feed-publisher:dashboard.direct-url")}} <code>{directUrl}</code></p>
				</div>
			</div>
		</div>
	</div>
</div>

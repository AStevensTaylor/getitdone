package app.getitdone.proofs

import android.content.Context
import androidx.activity.ComponentActivity
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.reflect.KClass
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

private val AWAKE = setOf(SleepSessionRecord.STAGE_TYPE_AWAKE, SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED, SleepSessionRecord.STAGE_TYPE_OUT_OF_BED)

private data class Span(val start: Instant, val end: Instant)

/** Adds up what Health Connect recorded, leaving out what was typed in by hand. */
class HealthModule : Module() {
  private val context: Context get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("Health")

    /**
     * How much was recorded between two times, in ms: "steps", or minutes of "exercise" or "sleep". Sleep belongs to
     * the day it ended on, so it also counts from before `from`. Resolves to an `amount` or a `problem`.
     */
    AsyncFunction("count") Coroutine { what: String, from: Double, to: Double ->
      when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> count(what, Instant.ofEpochMilli(from.toLong()), Instant.ofEpochMilli(to.toLong()))
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> mapOf("problem" to "missing")
        else -> mapOf("problem" to "unsupported")
      }
    }
  }

  private suspend fun count(what: String, from: Instant, to: Instant): Map<String, Any> {
    val client = HealthConnectClient.getOrCreate(context)
    val type = when (what) { "steps" -> StepsRecord::class; "exercise" -> ExerciseSessionRecord::class; else -> SleepSessionRecord::class }
    if (!allowed(client, HealthPermission.getReadPermission(type))) return mapOf("problem" to "refused")
    val amount = when (what) {
      "steps" -> steps(client, from, to)
      "exercise" -> minutes(recorded(client, ExerciseSessionRecord::class, from, to).map { Span(maxOf(it.startTime, from), minOf(it.endTime, to)) })
      else -> sleep(recorded(client, SleepSessionRecord::class, from, to).filter { it.endTime >= from && it.endTime <= to })
    }
    return mapOf("amount" to amount.toDouble())
  }

  private suspend fun allowed(client: HealthConnectClient, permission: String): Boolean {
    if (permission in client.permissionController.getGrantedPermissions()) return true
    val activity = appContext.currentActivity as? ComponentActivity ?: return false
    return withContext(Dispatchers.Main) {
      suspendCancellableCoroutine { done ->
        val ask = activity.activityResultRegistry.register("health-${UUID.randomUUID()}", PermissionController.createRequestPermissionResultContract()) { done.resume(permission in it) }
        done.invokeOnCancellation { ask.unregister() }
        ask.launch(setOf(permission))
      }
    }
  }

  /** The records that reach into this time and weren't typed in. */
  private suspend fun <T : Record> recorded(client: HealthConnectClient, type: KClass<T>, from: Instant, to: Instant, typed: Boolean = false): List<T> {
    val found = mutableListOf<T>()
    var page: String? = null
    do {
      // Records are found by when they start, so look further back for those that were still going
      val r = client.readRecords(ReadRecordsRequest(type, TimeRangeFilter.between(from.minus(Duration.ofDays(1)), to), pageToken = page))
      found += r.records.filter { (it.metadata.recordingMethod == Metadata.RECORDING_METHOD_MANUAL_ENTRY) == typed }
      page = r.pageToken
    } while (page != null)
    return found
  }

  /**
   * Health Connect's own total, which counts a time that several apps recorded only once, less everything typed in.
   * Where a typed entry overlaps a real one this may come to too little, but never to too much.
   */
  private suspend fun steps(client: HealthConnectClient, from: Instant, to: Instant): Long {
    val all = client.aggregate(AggregateRequest(setOf(StepsRecord.COUNT_TOTAL), TimeRangeFilter.between(from, to)))[StepsRecord.COUNT_TOTAL] ?: 0
    val typed = recorded(client, StepsRecord::class, from, to, typed = true).filter { it.endTime > from }.sumOf { it.count }
    return maxOf(0, all - typed)
  }

  /** The time asleep: each session without the parts awake. */
  private fun sleep(sessions: List<SleepSessionRecord>) = minutes(sessions.flatMap { session ->
    var start = session.startTime
    val asleep = mutableListOf<Span>()
    for (awake in session.stages.filter { it.stage in AWAKE }.sortedBy { it.startTime }) {
      asleep += Span(start, awake.startTime)
      start = awake.endTime
    }
    asleep + Span(start, session.endTime)
  })

  /** How long these cover together, in whole minutes. Where they overlap, that time counts once. */
  private fun minutes(spans: List<Span>): Long {
    var total = Duration.ZERO
    var covered = Instant.MIN
    for (span in spans.sortedBy { it.start }) {
      val start = maxOf(span.start, covered)
      if (span.end > start) {
        total += Duration.between(start, span.end)
        covered = span.end
      }
    }
    return total.toMinutes()
  }
}

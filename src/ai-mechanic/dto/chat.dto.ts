import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsBase64,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** The car, as far as the app could tell from its VIN (or the driver). */
export class VehicleDto {
  /** ISO 3779: 17 characters, never I, O or Q. Absent on cars that do not
   *  report it (many GCC-market cars answer no VIN over OBD). */
  @IsOptional()
  @Matches(/^[A-HJ-NPR-Z0-9]{17}$/i)
  vin?: string;

  @IsOptional() @IsString() @MaxLength(60) make?: string;
  @IsOptional() @IsString() @MaxLength(60) model?: string;
  @IsOptional() @IsString() @MaxLength(10) year?: string;
  @IsOptional() @IsString() @MaxLength(60) country?: string;
}

/** One trouble code as the app read it. */
export class DtcDto {
  /** P/C/B/U + 4 hex digits, optionally a UDS failure-type byte (P0420-00);
   *  or a maker's raw 6-hex-digit code (BMW modules: 480A12). */
  @Matches(/^([PCBU][0-9A-F]{4}(-[0-9A-F]{2})?|[0-9A-F]{6})$/i)
  code: string;

  /** The app's own one-line description, if it has one. */
  @IsOptional() @IsString() @MaxLength(300) description?: string;

  /** Pending (mode 07): seen once, not yet confirmed by the ECU. */
  @IsOptional() @IsBoolean() pending?: boolean;

  /** Module it came from on a manufacturer scan (ABS, airbag…). */
  @IsOptional() @IsString() @MaxLength(60) module?: string;

  /** Sensor snapshot when the fault was set; label → reading. */
  @IsOptional() @IsObject() freezeFrame?: Record<string, string>;

  /** Set when the code came back after being cleared on this date. */
  @IsOptional() @IsISO8601() clearedAt?: string;

  /** The app's offline advice for the code, already in plain words. */
  @IsOptional() @IsString() @MaxLength(1500) advice?: string;
}

/** What a pre-purchase check found beyond the codes. */
export class InspectionDto {
  /** The app's own findings, one line each, most serious first. */
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  findings: string[];

  /** PID 0131 / 0130 / 014E: since the codes were last cleared. */
  @IsOptional() @IsInt() @Min(0) @Max(65535) distanceSinceClearKm?: number;
  @IsOptional() @IsInt() @Min(0) @Max(255) warmUpsSinceClear?: number;
  @IsOptional() @IsInt() @Min(0) @Max(65535) minutesSinceClear?: number;

  /** PID 0121: km driven with the check-engine lamp on. */
  @IsOptional() @IsInt() @Min(0) @Max(65535) milDistanceKm?: number;

  @IsOptional() @IsBoolean() milOn?: boolean;

  /** Emissions monitors that have not completed. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  monitorsNotReady?: string[];

  /** Modules that could not be read: unknown, not clean. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  modulesNotRead?: string[];

  /** One battery reading, engine off or as found. */
  @IsOptional() @IsNumber() @Min(0) @Max(30) batteryVolts?: number;
}

/** A photo the user attached, e.g. of a warning light on the dashboard. */
export class ChatImageDto {
  @IsIn(['image/jpeg', 'image/png', 'image/webp'])
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';

  /** Base64, at most ~1.5 MB of image (the phone resizes it first). */
  @IsBase64()
  @MaxLength(2_000_000)
  data: string;
}

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(4000)
  content: string;

  /** Only on user turns. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ChatImageDto)
  image?: ChatImageDto;
}

export class ChatDto {
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle: VehicleDto;

  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => DtcDto)
  codes: DtcDto[];

  /** False when the chat was opened before any scan: no codes are known,
   *  which is not the same as the car having none. */
  @IsOptional() @IsBoolean() scanned?: boolean;

  /** 'pre_purchase': the user is a prospective buyer checking the car. */
  @IsOptional()
  @IsIn(['diagnosis', 'pre_purchase'])
  purpose?: 'diagnosis' | 'pre_purchase';

  @IsOptional()
  @ValidateNested()
  @Type(() => InspectionDto)
  inspection?: InspectionDto;

  /** The whole conversation so far, oldest first, ending with the user. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages: ChatMessageDto[];

  @IsIn(['ar', 'en'])
  language: 'ar' | 'en';
}
